CREATE TABLE journal_entries (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('draft','private')),
  revision INTEGER NOT NULL DEFAULT 1,
  updated TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0,1)),
  publication TEXT,
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  operation TEXT CHECK (operation IN ('publish','withdraw')),
  operation_phase TEXT CHECK (operation_phase IN ('git','deploy')),
  operation_commit TEXT,
  operation_parent TEXT,
  CHECK ((operation IS NULL) = (operation_phase IS NULL)),
  CHECK (operation_phase IS NOT 'deploy' OR operation_commit IS NOT NULL),
  CHECK ((mode <> 'private' AND deleted = 0) OR (publication IS NULL AND operation IS NULL))
);
CREATE INDEX journal_recent ON journal_entries(deleted, updated DESC);
CREATE TABLE journal_versions (
  entry TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  source TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('draft','private')),
  updated TEXT NOT NULL,
  PRIMARY KEY (entry, revision)
);
CREATE TABLE journal_media (
  id TEXT PRIMARY KEY,
  entry TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  format TEXT NOT NULL CHECK (format IN ('png','jpg','webp')),
  data TEXT NOT NULL
);
CREATE INDEX journal_media_entry ON journal_media(entry);
CREATE TABLE journal_restore_guard (n INTEGER NOT NULL CHECK (n = 0));
CREATE TRIGGER journal_keep_versions BEFORE UPDATE OF revision ON journal_entries
WHEN OLD.revision <> NEW.revision
BEGIN
  INSERT INTO journal_versions VALUES (OLD.id, OLD.revision, OLD.source, OLD.mode, OLD.updated);
  DELETE FROM journal_versions WHERE entry = OLD.id AND revision <= NEW.revision - 31;
END;
CREATE TABLE journal_sessions (
  token TEXT PRIMARY KEY,
  expires INTEGER NOT NULL
);
CREATE TABLE journal_login_attempts (
  address TEXT NOT NULL,
  window INTEGER NOT NULL,
  attempts INTEGER NOT NULL,
  PRIMARY KEY (address, window)
);
