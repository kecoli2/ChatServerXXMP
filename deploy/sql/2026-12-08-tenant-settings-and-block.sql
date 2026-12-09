BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261208124645_TenantSettingsAndBlock'
)
BEGIN
    ALTER TABLE [chat].[Users] ADD [BlockedAt] datetime2 NULL;
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261208124645_TenantSettingsAndBlock'
)
BEGIN
    ALTER TABLE [chat].[Users] ADD [BlockedReason] nvarchar(500) NULL;
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261208124645_TenantSettingsAndBlock'
)
BEGIN
    ALTER TABLE [chat].[Tenants] ADD [AttachmentsEnabled] bit NOT NULL DEFAULT CAST(1 AS bit);
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261208124645_TenantSettingsAndBlock'
)
BEGIN
    ALTER TABLE [chat].[Tenants] ADD [GroupsEnabled] bit NOT NULL DEFAULT CAST(1 AS bit);
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261208124645_TenantSettingsAndBlock'
)
BEGIN
    ALTER TABLE [chat].[Tenants] ADD [MaxAttachmentMb] int NULL;
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261208124645_TenantSettingsAndBlock'
)
BEGIN
    ALTER TABLE [chat].[Tenants] ADD [MaxGroupMembers] int NULL;
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261208124645_TenantSettingsAndBlock'
)
BEGIN
    INSERT INTO [chat].[__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261208124645_TenantSettingsAndBlock', N'10.0.15');
END;

COMMIT;
GO

