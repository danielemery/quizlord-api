import mime from 'mime';
import { v4 as uuidv4 } from 'uuid';

import { ExtractQuizQuestionsResult, GeminiService } from '../ai/gemini.service.js';
import { S3FileService } from '../file/s3.service.js';
import {
  QuizCompletion as QuizCompletionPersistenceModel,
  QuizCompletionQuestionResult as QuizCompletionQuestionResultPersistenceModel,
  QuizCompletionUser as QuizCompletionUserPersistenceModel,
  QuizImage as QuizImagePersistenceModel,
  QuizImageType,
  Quiz as QuizPersistenceModel,
  QuizType,
  User as UserPersistenceModel,
} from '../generated/prisma/client.js';
import { SQSQueuePublisherService } from '../queue/sqs-publisher.service.js';
import { UserService } from '../user/user.service.js';
import { logger } from '../util/logger.js';
import {
  Quiz,
  QuizCompletion,
  QuizCompletionQuestionResult,
  QuizCompletionWithQuestionResults,
  QuizFilters,
  QuizImage,
} from './quiz.dto.js';
import { MustProvideAtLeastOneFileError } from './quiz.errors.js';
import { QuizPersistence } from './quiz.persistence.js';

const MAXIMUM_QUIZ_PAGE_SIZE = 100;

export class QuizService {
  #persistence: QuizPersistence;
  #fileService: S3FileService;
  #userService: UserService;
  #geminiService: GeminiService;
  #queuePublisherService: SQSQueuePublisherService;

  constructor(
    persistence: QuizPersistence,
    fileService: S3FileService,
    userService: UserService,
    geminiService: GeminiService,
    queuePublisherService: SQSQueuePublisherService,
  ) {
    this.#persistence = persistence;
    this.#fileService = fileService;
    this.#userService = userService;
    this.#geminiService = geminiService;
    this.#queuePublisherService = queuePublisherService;
  }

  /**
   * Get a paginated list of quizzes along with their completions of it for a user.
   * @param email The email of the user to get quizzes for.
   * @param first The number of quizzes to get, defaults to the maximum of 100.
   * @param afterId Optionally an id to use as a cursor to get quizzes after.
   * @param filters Optionally filters to apply to the quizzes.
   * @returns A list of quizzes for the user and a cursor to load the next set of quizzes.
   */
  async getQuizzesWithUsersResults(
    email: string,
    first: number = MAXIMUM_QUIZ_PAGE_SIZE,
    afterId?: string,
    filters?: QuizFilters,
  ) {
    const { data, hasMoreRows } = await this.#persistence.getQuizzesWithUserResults({
      userEmail: email,
      afterId,
      limit: first,
      filters,
    });
    return { data: data.map((entry) => this.#quizPersistenceWithMyCompletionsToQuiz(entry)), hasMoreRows };
  }

  /**
   * Get a quiz along with all its completions and images.
   * @param id Id of the quiz to get details for.
   * @returns The quiz and its completions.
   */
  async getQuizDetails(id: string) {
    const quiz = await this.#persistence.getQuizByIdWithResults({
      id,
    });
    const {
      images,
      completions,
      uploadedByUser,
      aiProcessingCertaintyPercent,
      aiProcessingModel,
      notes,
      questions,
      ...quizFieldsThatDoNotRequireTransform
    } = quiz;
    return {
      ...quizFieldsThatDoNotRequireTransform,
      completions: completions.map((entry) =>
        this.#quizCompletionPersistenceWithQuestionResultsToQuizCompletion(entry),
      ),
      images: images.map((entry) => this.#quizImagePersistenceToQuizImage(entry)),
      uploadedBy: {
        id: uploadedByUser.id,
        email: uploadedByUser.email,
        name: uploadedByUser.name ?? undefined,
      },
      aiProcessingCertaintyPercent: aiProcessingCertaintyPercent ? Number(aiProcessingCertaintyPercent) : undefined,
      aiProcessingModel: aiProcessingModel ?? undefined,
      reportedInaccurateOCR: notes.some((note) => note.noteType === 'INACCURATE_OCR'),
      questions: questions?.map((question) => ({
        id: question.id,
        questionNum: question.questionNum,
        question: question.question ?? undefined,
        answer: question.answer ?? undefined,
      })),
    };
  }

  /**
   * Create a quiz.
   * The images are not provided directly here, but rather signed links
   * are returned that can be used to upload.
   *
   * The quiz will only be marked as ready once the images have been uploaded.
   *
   * @param userId The id of the user creating the quiz.
   * @param quizDetails The type, date and files for the quiz.
   * @returns The created quiz and links that should be used for uploading the files.
   */
  async createQuiz(
    userId: string,
    {
      type,
      date,
      files,
    }: {
      /** The type of quiz being created. */
      type: QuizType;
      /** The date the quiz was published. */
      date: Date;
      /** Images for the quiz. */
      files: {
        /** Name of the file. */
        fileName: string;
        /** What the image is of. */
        type: QuizImageType;
      }[];
    },
  ) {
    if (files.length === 0) {
      throw new MustProvideAtLeastOneFileError();
    }

    const user = await this.#userService.getUser(userId);

    const uuid = uuidv4();
    const filesWithKeys = files.map((file) => ({
      ...file,
      imageKey: this.#fileService.createKey(uuid, file.fileName),
    }));
    const [createdQuiz, ...uploadLinks] = await Promise.all([
      this.#persistence.createQuizWithImages(
        {
          id: uuid,
          date,
          type,
          uploadedAt: new Date(),
          uploadedByUserId: userId,
          aiProcessingState: 'NOT_QUEUED',
          aiProcessingCertaintyPercent: null,
          aiProcessingModel: null,
        },
        filesWithKeys.map((file) => ({
          imageKey: file.imageKey,
          type: file.type,
          state: 'PENDING_UPLOAD',
        })),
      ),
      ...filesWithKeys.map((entry) => this.#populateFileWithUploadLink(entry)),
    ]);
    return {
      quiz: this.#quizPersistenceWithMyCompletionsToQuiz({
        ...createdQuiz,
        completions: [],
        uploadedByUser: {
          id: userId,
          email: user.email,
          name: user.name ?? null,
        },
      }),
      uploadLinks: uploadLinks.map((ul) => ({ fileName: ul.fileName, link: ul.uploadLink })),
    };
  }

  async completeQuiz({
    email,
    quizId,
    completedBy,
    score,
    questionResults,
  }: {
    email: string;
    quizId: string;
    completedBy: string[];
    score?: number;
    questionResults?: QuizCompletionQuestionResult[];
  }) {
    if (!completedBy.includes(email)) {
      throw new Error('Can only enter quiz completions which you participate in.');
    }
    const uuid = uuidv4();
    this.validateQuestionResults(questionResults);
    const computedScore = this.computeScore(score, questionResults);
    const completion = await this.#persistence.createQuizCompletion(
      quizId,
      uuid,
      new Date(),
      completedBy,
      computedScore,
      questionResults,
    );
    return { completion: this.#quizCompletionPersistenceToQuizCompletion(completion) };
  }

  /**
   * Checks that the provided question results are valid.
   * This means:
   * - There are no duplicate numbers
   * - The numbers are in the range of 1 to the number of questions in the quiz
   * @param questionResults The question results to validate.
   */
  validateQuestionResults(questionResults?: QuizCompletionQuestionResult[]) {
    if (!questionResults || questionResults.length === 0) {
      return;
    }
    const questionNumbers = questionResults.map((result) => result.questionNum);
    const uniqueQuestionNumbers = new Set(questionNumbers);
    if (uniqueQuestionNumbers.size !== questionNumbers.length) {
      throw new Error('Duplicate question numbers found in question results');
    }
    const maxQuestionNumber = Math.max(...questionNumbers);
    if (maxQuestionNumber > questionResults.length) {
      throw new Error(
        `Question numbers must be less than or equal to the number of questions (${questionResults.length})`,
      );
    }
  }

  /**
   * Compute the score to be used for a quiz completion.
   * If a score is provided, it will be used directly.
   * If question results are provided, they will be used to compute the score.
   * If both are provided, they must match.
   * @param score The provided total score for the quiz.
   * @param questionResults The individual question results for the quiz.
   * @returns The computed score for the quiz.
   */
  computeScore(score?: number, questionResults?: QuizCompletionQuestionResult[]) {
    if (score === undefined && (questionResults === undefined || questionResults.length === 0)) {
      throw new Error('Must provide either a score or individual question results to compute a score');
    }
    if (questionResults !== undefined && questionResults.length > 0) {
      const individualScore = questionResults.reduce((acc, result) => {
        switch (result.score) {
          case 'CORRECT':
            return acc + 1;
          case 'HALF_CORRECT':
            return acc + 0.5;
          case 'INCORRECT':
            return acc;
          default:
            throw new Error(`Unknown score ${String(result.score)}`);
        }
      }, 0);
      if (score !== undefined && score !== individualScore) {
        throw new Error('Provided score does not match individual question results');
      }
      return individualScore;
    }
    return score as number;
  }

  async markQuizImageReady(imageKey: string) {
    const quizImage = await this.#persistence.getQuizImage(imageKey);
    if (!quizImage) {
      throw new Error(`Unable to find quizImage with key ${imageKey}`);
    }
    await this.#persistence.markQuizImageReady(imageKey);

    // If all pending images are now ready, we can send them to the AI for processing
    if (await this.#persistence.allQuizImagesAreReady(quizImage.quizId)) {
      await this.queueQuizForAIProcessing(quizImage.quizId);
    }
  }

  async queueQuizForAIProcessing(quizId: string) {
    await this.#queuePublisherService.queueAiProcessing(quizId);
    await this.#persistence.markQuizAIExtractionQueued(quizId);
  }

  /**
   * Get the max score for a quiz type.
   * @param quizType The type of quiz to get the max score for.
   * @returns The max score for the quiz type.
   */
  getMaxScoreForQuizType(quizType: QuizType) {
    switch (quizType) {
      case 'BRAINWAVES':
        return 50;
      case 'SHARK':
        return 20;
      default:
        throw new Error(`Unknown quizType ${String(quizType)}`);
    }
  }

  /**
   * Get a paginated list of quiz percentages for a user.
   * @param email The email of the user to get quiz percentages for.
   * @param first The number of quiz percentages to get, defaults to the maximum of 100.
   * @param afterId Optionally an id to use as a cursor to get quiz percentages after. This will have been provided in a previous call to this function.
   * @returns A list of quiz percentages (as a number between 0 and 1) for the user in stats and a cursor to load the next set of scores.
   */
  async quizScorePercentagesForUser(email: string, first = 100, afterId?: string) {
    const { data, hasMoreRows } = await this.#persistence.getCompletionScoreWithQuizTypesForUser({
      email,
      limit: first,
      afterId,
    });
    return {
      stats: data.map((completion) => {
        const maxScore = this.getMaxScoreForQuizType(completion.quiz.type);
        return Number(completion.score) / maxScore;
      }),
      cursor: hasMoreRows ? data[data.length - 1]?.id : undefined,
    };
  }

  /**
   * Get the most recent `first` quiz completions along with their participants.
   * @param first The number of completions to get. Defaults to 20.
   * @returns The most recent `first` quiz completions along with their participants.
   */
  async getRecentQuizCompletions(first = 20) {
    const recent = await this.#persistence.getRecentQuizCompletions({ limit: first });
    return recent.map((completion) => ({
      id: completion.id,
      quizId: completion.quiz.id,
      quizType: completion.quiz.type,
      quizDate: completion.quiz.date,
      completionDate: completion.completedAt,
      score: Number(completion.score),
    }));
  }

  /**
   * Get the most recent `first` quiz uploads.
   * @param first The number of quizzes to get. Defaults to 20.
   * @returns The most recent `first` quiz uploads.
   */
  async getRecentQuizUploads(first = 20) {
    const recent = await this.#persistence.getRecentQuizUploads({ limit: first });
    return recent.map((quiz) => ({
      id: quiz.id,
      type: quiz.type,
      date: quiz.date,
      uploadedAt: quiz.uploadedAt,
      uploadedBy: {
        name: quiz.uploadedByUser.name,
        email: quiz.uploadedByUser.email,
      },
    }));
  }

  async #populateFileWithUploadLink(file: { fileName: string; type: QuizImageType; imageKey: string }) {
    const uploadLink = await this.#fileService.generateSignedUploadUrl(file.imageKey);
    return {
      ...file,
      uploadLink,
    };
  }

  #quizImagePersistenceToQuizImage(quizImage: QuizImagePersistenceModel): QuizImage {
    return {
      imageLink: this.#fileService.keyToUrl(quizImage.imageKey),
      state: quizImage.state,
      type: quizImage.type,
    };
  }

  #quizCompletionPersistenceToQuizCompletion(
    quizCompletion: Omit<QuizCompletionPersistenceModel, 'id' | 'quizId'> & {
      completedBy: (QuizCompletionUserPersistenceModel & {
        user: Pick<UserPersistenceModel, 'id' | 'email' | 'name'> | null;
      })[];
    },
  ): QuizCompletion {
    const { completedBy, score, ...otherFields } = quizCompletion;
    return {
      ...otherFields,
      completedBy: completedBy.map((user) => {
        if (user.user === null) {
          throw new Error('Persistence incorrectly retrieved non-matching quizCompletion');
        }
        return {
          id: user.user.id,
          email: user.user.email,
          name: user.user.name ?? undefined,
        };
      }),
      score: Number(score),
    };
  }

  #quizPersistenceWithMyCompletionsToQuiz(
    quiz: QuizPersistenceModel & {
      uploadedByUser: Pick<UserPersistenceModel, 'id' | 'email' | 'name'>;
      completions: (Omit<QuizCompletionPersistenceModel, 'id' | 'quizId'> & {
        completedBy: (QuizCompletionUserPersistenceModel & {
          user: Pick<UserPersistenceModel, 'id' | 'email' | 'name'> | null;
        })[];
      })[];
    },
  ): Quiz {
    const { completions, uploadedByUser, ...quizWithoutImageKey } = quiz;
    return {
      ...quizWithoutImageKey,
      myCompletions: completions.map((entry) => this.#quizCompletionPersistenceToQuizCompletion(entry)),
      uploadedBy: {
        id: uploadedByUser.id,
        email: uploadedByUser.email,
        name: uploadedByUser.name ?? undefined,
      },
    };
  }

  #quizCompletionPersistenceWithQuestionResultsToQuizCompletion(
    quizCompletion: Omit<QuizCompletionPersistenceModel, 'id' | 'quizId'> & {
      completedBy: (QuizCompletionUserPersistenceModel & {
        user: Pick<UserPersistenceModel, 'id' | 'email' | 'name'> | null;
      })[];
      questionResults: Pick<QuizCompletionQuestionResultPersistenceModel, 'questionId' | 'score'>[];
    },
  ): QuizCompletionWithQuestionResults {
    const { completedBy, questionResults, score, ...otherFields } = quizCompletion;
    return {
      ...otherFields,
      completedBy: completedBy.map((user) => {
        if (user.user === null) {
          throw new Error('Persistence incorrectly retrieved non-matching quizCompletion');
        }
        return {
          id: user.user.id,
          email: user.user.email,
          name: user.user.name ?? undefined,
        };
      }),
      score: Number(score),
      questionResults,
    };
  }

  async markQuizIllegible(quizId: string, userEmail: string): Promise<void> {
    await this.#persistence.addQuizNote({
      quizId,
      noteType: 'ILLEGIBLE',
      submittedAt: new Date(),
      userEmail,
    });
  }

  async markInaccurateOCR(quizId: string, userEmail: string): Promise<void> {
    await this.#persistence.addQuizNote({
      quizId,
      noteType: 'INACCURATE_OCR',
      submittedAt: new Date(),
      userEmail,
    });
  }

  async aiProcessQuiz(quizId: string) {
    try {
      const quiz = await this.#persistence.getQuizByIdWithResults({ id: quizId });
      const imageMetadata = quiz.images.map((image) => ({
        quizImageUrl: this.#fileService.keyToUrl(image.imageKey),
        mimeType: mime.getType(image.imageKey),
        type: image.type,
      }));
      if (this.#imageMetadataIsValid(imageMetadata)) {
        const questionCount = this.getMaxScoreForQuizType(quiz.type);
        let extractionResult: ExtractQuizQuestionsResult | undefined;
        try {
          extractionResult = await this.#geminiService.extractQuizQuestions(questionCount, imageMetadata);
        } catch (err) {
          logger.error('Error extracting questions for quiz', { quizId, exception: err });
        }

        logger.info('AI extraction result', { quizId, hasResult: !!extractionResult });
        if (extractionResult && extractionResult.questions && extractionResult.questions.length === questionCount) {
          logger.info('Successfully extracted questions for quiz', {
            quizId,
            questionCount: extractionResult.questions.length,
          });
          await this.#persistence.upsertQuizQuestionsAfterAIExtraction(
            quizId,
            extractionResult.questions.map(({ questionNumber, ...rest }) => ({
              ...rest,
              questionNum: questionNumber,
            })),
            'COMPLETED',
            extractionResult.model,
            extractionResult.confidence,
          );
        } else {
          await this.#persistence.upsertQuizQuestionsAfterAIExtraction(
            quizId,
            [
              // Generate empty questions for the quiz
              ...Array.from({ length: questionCount }, (_, i) => ({
                questionNum: i + 1,
              })),
            ],
            'ERRORED',
            extractionResult?.model ?? null,
          );
        }
      }
    } catch (err) {
      logger.error('Unexpected error during AI processing, marking quiz as errored', { quizId, exception: err });
      try {
        await this.#persistence.markQuizAIExtractionErrored(quizId);
      } catch (markingErr) {
        logger.error('Failed to mark quiz as errored', { quizId, exception: markingErr });
      }
      throw err;
    }
  }

  #imageMetadataIsValid(
    imageMetadata: { quizImageUrl: string | null; mimeType: string | null; type: QuizImageType }[],
  ): imageMetadata is { quizImageUrl: string; mimeType: string; type: QuizImageType }[] {
    if (imageMetadata.some((image) => !image.mimeType)) {
      throw new Error(`Unable to determine mime type for some images in quiz, not attempting question extraction`);
    }
    if (imageMetadata.some((image) => !image.quizImageUrl)) {
      throw new Error(`Unable to determine url for some images in quiz, not attempting question extraction`);
    }
    return true;
  }
}
