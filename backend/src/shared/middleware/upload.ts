import type { RequestHandler } from 'express';
import multer from 'multer';
import { AppError } from './errorHandler';

/**
 * In-memory file upload for lead CSV/XLSX imports.
 *
 * Security: enforces a 10MB size limit (TRD §10.4). Content-type / extension
 * validation is performed in the handler so we can return a clean 400 instead
 * of relying on multer's fileFilter (which would surface as a 500).
 */
const MAX_BYTES = 10 * 1024 * 1024; // 10MB

const storage = multer.memoryStorage();

export const leadImportUpload = multer({
  storage,
  limits: { fileSize: MAX_BYTES },
});

/**
 * In-memory upload for template attachments (images/PDFs sent alongside
 * WhatsApp/email messages). Kept in memory — the service layer writes the
 * buffer to disk itself so it controls the filename and storage path.
 * Content-type validation happens in the handler, same rationale as above.
 */
const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024; // 10MB

export const templateAttachmentUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: ATTACHMENT_MAX_BYTES },
});

const uploadMetaSample = multer({
  storage,
  limits: { fileSize: MAX_BYTES, files: 1, fields: 1, fieldSize: 32_768 },
}).single('file');

export const metaWhatsAppHeaderUpload: RequestHandler = (req, res, next) => {
  uploadMetaSample(req, res, (error?: unknown) => {
    if (error instanceof multer.MulterError) {
      const tooLarge = error.code === 'LIMIT_FILE_SIZE';
      next(
        new AppError(
          tooLarge ? 'Header samples must be 10 MB or smaller.' : 'Invalid header sample upload.',
          tooLarge ? 413 : 400,
        ),
      );
      return;
    }
    next(error);
  });
};

/**
 * In-memory upload for the standalone Files library — reusable files any
 * message/sequence step can reference. Same size limit and in-memory
 * rationale as templateAttachmentUpload.
 */
export const fileLibraryUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: ATTACHMENT_MAX_BYTES },
});
