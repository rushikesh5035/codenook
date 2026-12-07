-- Additive foundation for GitHub App installations and repository indexing state.
-- Existing repositories keep a NULL status because their Pinecone indexing
-- state cannot be reliably inferred from the current database.
CREATE TYPE "RepositoryIndexStatus" AS ENUM (
  'CONNECTING',
  'INDEXING',
  'READY',
  'FAILED',
  'UPDATING'
);

ALTER TABLE "repository"
ADD COLUMN "githubInstallationId" BIGINT,
ADD COLUMN "indexingStatus" "RepositoryIndexStatus",
ADD COLUMN "indexingError" TEXT,
ADD COLUMN "indexedAt" TIMESTAMP(3);

CREATE TABLE "github_installation" (
  "id" BIGINT NOT NULL,
  "accountId" BIGINT NOT NULL,
  "accountLogin" TEXT NOT NULL,
  "accountType" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "github_installation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "github_installation_user" (
  "installationId" BIGINT NOT NULL,
  "userId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "github_installation_user_pkey" PRIMARY KEY ("installationId", "userId")
);

CREATE UNIQUE INDEX "github_installation_accountId_key"
ON "github_installation"("accountId");

CREATE INDEX "repository_githubInstallationId_idx"
ON "repository"("githubInstallationId");

CREATE INDEX "github_installation_user_userId_idx"
ON "github_installation_user"("userId");

ALTER TABLE "repository"
ADD CONSTRAINT "repository_githubInstallationId_fkey"
FOREIGN KEY ("githubInstallationId") REFERENCES "github_installation"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "github_installation_user"
ADD CONSTRAINT "github_installation_user_installationId_fkey"
FOREIGN KEY ("installationId") REFERENCES "github_installation"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "github_installation_user"
ADD CONSTRAINT "github_installation_user_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "user"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
