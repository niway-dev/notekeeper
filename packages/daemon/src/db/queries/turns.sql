-- name: insertTurnIfAbsent
INSERT INTO turns_buffer (turn_id, canonical_thread_id, user_message_id, user_text, assistant_message_id,
                          assistant_text, assistant_model, turn_created_at, ingested_at)
VALUES (:turn_id, :canonical_thread_id, :user_message_id, :user_text, :assistant_message_id,
        :assistant_text, :assistant_model, :turn_created_at, :ingested_at)
ON CONFLICT (turn_id) DO NOTHING;

-- name: listUnextractedTurns
SELECT turn_id, canonical_thread_id, user_message_id, user_text, assistant_message_id,
       assistant_text, assistant_model, turn_created_at, ingested_at, extracted_at
FROM turns_buffer
WHERE canonical_thread_id = :canonical_thread_id AND extracted_at IS NULL
ORDER BY turn_created_at ASC, turn_id ASC;

-- name: markTurnExtracted
UPDATE turns_buffer SET extracted_at = :extracted_at WHERE turn_id = :turn_id;
