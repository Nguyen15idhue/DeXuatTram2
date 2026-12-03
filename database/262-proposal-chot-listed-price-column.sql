SET NAMES utf8mb4;

UPDATE field_definitions
SET source_config = JSON_ARRAY_APPEND(
      source_config,
      '$.columns',
      JSON_OBJECT(
        'key', 'gia_niem_yet',
        'label', 'Giá niêm yết',
        'width', 160,
        'column_type', 'number',
        'display_format', 'dot',
        'readonly', TRUE
      )
    ),
    updated_at = NOW()
WHERE entity = 'station_proposals'
  AND `key` = 'chot_so_luong_tru'
  AND JSON_TYPE(JSON_EXTRACT(source_config, '$.columns')) = 'ARRAY'
  AND JSON_CONTAINS(JSON_EXTRACT(source_config, '$.columns'), JSON_OBJECT('key', 'gia_niem_yet')) = 0;
