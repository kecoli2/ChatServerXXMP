BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261209080128_SupportLine'
)
BEGIN
    ALTER TABLE [chat].[Tenants] ADD [SupportEnabled] bit NOT NULL DEFAULT CAST(0 AS bit);
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261209080128_SupportLine'
)
BEGIN
    ALTER TABLE [chat].[Tenants] ADD [SupportName] nvarchar(100) NULL;
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261209080128_SupportLine'
)
BEGIN
    INSERT INTO [chat].[__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261209080128_SupportLine', N'10.0.16');
END;

COMMIT;
GO

