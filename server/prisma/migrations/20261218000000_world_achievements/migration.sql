-- Kalıcı dünya durumu (kesilen nesneler + yerdeki eşyalar) ve başarımlar.
CREATE TABLE IF NOT EXISTS world_state (
  id INTEGER PRIMARY KEY,
  removed JSONB NOT NULL DEFAULT '[]'::jsonb,
  drops JSONB NOT NULL DEFAULT '[]'::jsonb,
  placed JSONB NOT NULL DEFAULT '[]'::jsonb,
  drop_seq INTEGER NOT NULL DEFAULT 0,
  placed_seq INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE user_progress
  ADD COLUMN IF NOT EXISTS achievements JSONB NOT NULL DEFAULT '[]'::jsonb;
