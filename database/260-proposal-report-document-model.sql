SET @has_report_document_model = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'proposal_report_documents'
    AND COLUMN_NAME = 'report_model'
);
SET @add_report_document_model = IF(@has_report_document_model = 0,
  'ALTER TABLE proposal_report_documents ADD COLUMN report_model ENUM(''NQ'',''LK'',''TDT'') DEFAULT NULL',
  'SELECT 1');
PREPARE stmt_report_document_model FROM @add_report_document_model;
EXECUTE stmt_report_document_model;
DEALLOCATE PREPARE stmt_report_document_model;
