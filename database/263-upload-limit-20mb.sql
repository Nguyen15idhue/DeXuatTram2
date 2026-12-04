UPDATE field_definitions
SET file_config = JSON_SET(file_config, '$.maxSize', 20), updated_at = NOW()
WHERE type = 'file'
  AND JSON_UNQUOTE(JSON_EXTRACT(file_config, '$.maxSize')) = '10';

UPDATE help_articles
SET content_html = REPLACE(content_html, 'file vượt 10MB hoặc định dạng', 'file vượt giới hạn hoặc định dạng'),
    content_json = CAST(REPLACE(CAST(content_json AS CHAR CHARACTER SET utf8mb4),
      'file vượt 10MB hoặc định dạng', 'file vượt giới hạn hoặc định dạng') AS JSON),
    updated_at = NOW()
WHERE slug = 'g13-xem-chi-tiet'
  AND (content_html LIKE '%file vượt 10MB hoặc định dạng%' OR CAST(content_json AS CHAR CHARACTER SET utf8mb4) LIKE '%file vượt 10MB hoặc định dạng%');

UPDATE help_articles
SET content_html = REPLACE(content_html, 'Mỗi file tối đa 10MB;', 'Mỗi file tối đa 20MB hoặc theo giới hạn riêng của trường;'),
    content_json = CAST(REPLACE(CAST(content_json AS CHAR CHARACTER SET utf8mb4),
      'Mỗi file tối đa 10MB;', 'Mỗi file tối đa 20MB hoặc theo giới hạn riêng của trường;') AS JSON),
    updated_at = NOW()
WHERE slug = 'q07-tep-dinh-kem-khong-tai-len-duoc'
  AND (content_html LIKE '%Mỗi file tối đa 10MB;%' OR CAST(content_json AS CHAR CHARACTER SET utf8mb4) LIKE '%Mỗi file tối đa 10MB;%');
