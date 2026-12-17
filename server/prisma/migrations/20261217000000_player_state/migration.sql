-- Kayıtlı oyuncunun konum/can/karakter durumu (hesap başına, sunucuya özel).
ALTER TABLE "user_progress"
  ADD COLUMN IF NOT EXISTS "pos_x" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "pos_y" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "health" INTEGER DEFAULT 100,
  ADD COLUMN IF NOT EXISTS "max_health" INTEGER DEFAULT 100,
  ADD COLUMN IF NOT EXISTS "char_id" INTEGER DEFAULT 1;
