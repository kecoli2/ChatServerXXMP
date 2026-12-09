BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261209110856_SupportTickets'
)
BEGIN
    CREATE TABLE [chat].[SupportTickets] (
        [Id] uniqueidentifier NOT NULL,
        [TenantId] int NOT NULL,
        [UserId] int NOT NULL,
        [OpenedAt] datetime2 NOT NULL,
        [OpenedById] int NULL,
        [OpenedByName] nvarchar(100) NULL,
        [AssigneeId] int NULL,
        [AssigneeName] nvarchar(100) NULL,
        [AssignedAt] datetime2 NULL,
        [ClosedAt] datetime2 NULL,
        [ClosedById] int NULL,
        [ClosedByName] nvarchar(100) NULL,
        [FirstResponseAt] datetime2 NULL,
        [InCount] int NOT NULL,
        [OutCount] int NOT NULL,
        [Operators] nvarchar(400) NULL,
        [RatingRequested] bit NOT NULL,
        [Rating] tinyint NULL,
        [Resolved] bit NULL,
        [RatingComment] nvarchar(500) NULL,
        [RatedAt] datetime2 NULL,
        [RatingSkippedAt] datetime2 NULL,
        CONSTRAINT [PK_SupportTickets] PRIMARY KEY ([Id]),
        CONSTRAINT [FK_SupportTickets_Tenants_TenantId] FOREIGN KEY ([TenantId]) REFERENCES [chat].[Tenants] ([Id])
    );
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261209110856_SupportTickets'
)
BEGIN
    CREATE INDEX [IX_SupportTickets_OpenedAt] ON [chat].[SupportTickets] ([OpenedAt]);
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261209110856_SupportTickets'
)
BEGIN
    CREATE INDEX [IX_SupportTickets_TenantId_UserId_ClosedAt] ON [chat].[SupportTickets] ([TenantId], [UserId], [ClosedAt]);
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261209110856_SupportTickets'
)
BEGIN
    INSERT INTO [chat].[__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261209110856_SupportTickets', N'10.0.16');
END;

COMMIT;
GO

