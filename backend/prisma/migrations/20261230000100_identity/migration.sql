-- CreateTable
CREATE TABLE `portal_users` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `email` VARCHAR(254) NOT NULL,
    `passwordHash` VARCHAR(255) NOT NULL,
    `role` ENUM('superadmin', 'admin', 'user') NOT NULL DEFAULT 'user',
    `active` BOOLEAN NOT NULL DEFAULT true,
    `sessionVersion` INTEGER NOT NULL DEFAULT 1,

    UNIQUE INDEX `portal_users_email_key`(`email`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

-- CreateTable
CREATE TABLE `portal_applications` (
    `key` VARCHAR(64) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT true,

    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

-- CreateTable
CREATE TABLE `portal_grants` (
    `userId` INTEGER NOT NULL,
    `appKey` VARCHAR(64) NOT NULL,

    INDEX `portal_grants_appKey_idx`(`appKey`),
    PRIMARY KEY (`userId`, `appKey`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

-- CreateTable
CREATE TABLE `portal_sessions` (
    `digest` CHAR(64) NOT NULL,
    `userId` INTEGER NOT NULL,
    `userVersion` INTEGER NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,

    INDEX `portal_sessions_expiresAt_idx`(`expiresAt`),
    INDEX `portal_sessions_userId_idx`(`userId`),
    PRIMARY KEY (`digest`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

-- CreateTable
CREATE TABLE `portal_login_windows` (
    `digest` CHAR(64) NOT NULL,
    `bucket` INTEGER NOT NULL,
    `attempts` INTEGER NOT NULL,

    INDEX `portal_login_windows_bucket_idx`(`bucket`),
    PRIMARY KEY (`digest`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

-- AddForeignKey
ALTER TABLE `portal_grants` ADD CONSTRAINT `portal_grants_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `portal_users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `portal_grants` ADD CONSTRAINT `portal_grants_appKey_fkey` FOREIGN KEY (`appKey`) REFERENCES `portal_applications`(`key`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `portal_sessions` ADD CONSTRAINT `portal_sessions_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `portal_users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
