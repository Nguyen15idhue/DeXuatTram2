const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

// Multer signals a size limit at equality, so its limits use MAX_UPLOAD_BYTES + 1.
module.exports = { MAX_UPLOAD_BYTES };
