IF OBJECT_ID(N'[chat].[__EFMigrationsHistory]') IS NULL
BEGIN
    IF SCHEMA_ID(N'chat') IS NULL EXEC(N'CREATE SCHEMA [chat];');
    CREATE TABLE [chat].[__EFMigrationsHistory] (
        [MigrationId] nvarchar(150) NOT NULL,
        [ProductVersion] nvarchar(32) NOT NULL,
        CONSTRAINT [PK___EFMigrationsHistory] PRIMARY KEY ([MigrationId])
    );
END;
GO

BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202132435_Initial'
)
BEGIN
    IF SCHEMA_ID(N'chat') IS NULL EXEC(N'CREATE SCHEMA [chat];');
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202132435_Initial'
)
BEGIN
    CREATE TABLE [chat].[Tenants] (
        [Id] int NOT NULL,
        [Name] nvarchar(200) NOT NULL,
        [RetentionDays] int NOT NULL,
        [IsActive] bit NOT NULL,
        [CreatedAt] datetime2 NOT NULL,
        [UpdatedAt] datetime2 NOT NULL,
        CONSTRAINT [PK_Tenants] PRIMARY KEY ([Id])
    );
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202132435_Initial'
)
BEGIN
    CREATE TABLE [chat].[Attachments] (
        [Id] uniqueidentifier NOT NULL,
        [TenantId] int NOT NULL,
        [UploaderUserId] int NOT NULL,
        [Path] nvarchar(1024) NOT NULL,
        [ConversationType] nvarchar(16) NOT NULL,
        [ConversationId] nvarchar(64) NOT NULL,
        [SizeBytes] bigint NULL,
        [CreatedAt] datetime2 NOT NULL,
        [ExpiredAt] datetime2 NULL,
        [DeletedAt] datetime2 NULL,
        [DeleteAttempts] int NOT NULL,
        [LastError] nvarchar(500) NULL,
        CONSTRAINT [PK_Attachments] PRIMARY KEY ([Id]),
        CONSTRAINT [FK_Attachments_Tenants_TenantId] FOREIGN KEY ([TenantId]) REFERENCES [chat].[Tenants] ([Id])
    );
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202132435_Initial'
)
BEGIN
    CREATE TABLE [chat].[Groups] (
        [Id] uniqueidentifier NOT NULL,
        [TenantId] int NOT NULL,
        [Name] nvarchar(200) NOT NULL,
        [OwnerUserId] int NOT NULL,
        [RoomName] nvarchar(64) NOT NULL,
        [CreatedAt] datetime2 NOT NULL,
        [DeletedAt] datetime2 NULL,
        CONSTRAINT [PK_Groups] PRIMARY KEY ([Id]),
        CONSTRAINT [FK_Groups_Tenants_TenantId] FOREIGN KEY ([TenantId]) REFERENCES [chat].[Tenants] ([Id])
    );
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202132435_Initial'
)
BEGIN
    CREATE TABLE [chat].[Users] (
        [TenantId] int NOT NULL,
        [UserId] int NOT NULL,
        [JidLocal] nvarchar(64) NOT NULL,
        [DisplayName] nvarchar(200) NOT NULL,
        [Role] nvarchar(50) NULL,
        [PhotoPath] nvarchar(1024) NULL,
        [IsActive] bit NOT NULL,
        [XmppRegistered] bit NOT NULL,
        [CreatedAt] datetime2 NOT NULL,
        [UpdatedAt] datetime2 NOT NULL,
        CONSTRAINT [PK_Users] PRIMARY KEY ([TenantId], [UserId]),
        CONSTRAINT [FK_Users_Tenants_TenantId] FOREIGN KEY ([TenantId]) REFERENCES [chat].[Tenants] ([Id])
    );
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202132435_Initial'
)
BEGIN
    CREATE TABLE [chat].[ContactRules] (
        [TenantId] int NOT NULL,
        [UserId] int NOT NULL,
        [ContactUserId] int NOT NULL,
        CONSTRAINT [PK_ContactRules] PRIMARY KEY ([TenantId], [UserId], [ContactUserId]),
        CONSTRAINT [FK_ContactRules_Users_TenantId_ContactUserId] FOREIGN KEY ([TenantId], [ContactUserId]) REFERENCES [chat].[Users] ([TenantId], [UserId]),
        CONSTRAINT [FK_ContactRules_Users_TenantId_UserId] FOREIGN KEY ([TenantId], [UserId]) REFERENCES [chat].[Users] ([TenantId], [UserId])
    );
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202132435_Initial'
)
BEGIN
    CREATE TABLE [chat].[GroupMembers] (
        [GroupId] uniqueidentifier NOT NULL,
        [UserId] int NOT NULL,
        [TenantId] int NOT NULL,
        [IsOwner] bit NOT NULL,
        [JoinedAt] datetime2 NOT NULL,
        CONSTRAINT [PK_GroupMembers] PRIMARY KEY ([GroupId], [UserId]),
        CONSTRAINT [FK_GroupMembers_Groups_GroupId] FOREIGN KEY ([GroupId]) REFERENCES [chat].[Groups] ([Id]) ON DELETE CASCADE,
        CONSTRAINT [FK_GroupMembers_Users_TenantId_UserId] FOREIGN KEY ([TenantId], [UserId]) REFERENCES [chat].[Users] ([TenantId], [UserId])
    );
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202132435_Initial'
)
BEGIN
    CREATE INDEX [IX_Attachments_ExpiredAt_DeletedAt] ON [chat].[Attachments] ([ExpiredAt], [DeletedAt]);
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202132435_Initial'
)
BEGIN
    CREATE INDEX [IX_Attachments_TenantId_CreatedAt] ON [chat].[Attachments] ([TenantId], [CreatedAt]);
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202132435_Initial'
)
BEGIN
    CREATE INDEX [IX_ContactRules_TenantId_ContactUserId] ON [chat].[ContactRules] ([TenantId], [ContactUserId]);
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202132435_Initial'
)
BEGIN
    CREATE INDEX [IX_GroupMembers_TenantId_UserId] ON [chat].[GroupMembers] ([TenantId], [UserId]);
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202132435_Initial'
)
BEGIN
    CREATE UNIQUE INDEX [IX_Groups_RoomName] ON [chat].[Groups] ([RoomName]);
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202132435_Initial'
)
BEGIN
    CREATE INDEX [IX_Groups_TenantId_DeletedAt] ON [chat].[Groups] ([TenantId], [DeletedAt]);
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202132435_Initial'
)
BEGIN
    CREATE UNIQUE INDEX [IX_Users_JidLocal] ON [chat].[Users] ([JidLocal]);
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202132435_Initial'
)
BEGIN
    INSERT INTO [chat].[__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261202132435_Initial', N'10.0.16');
END;

COMMIT;
GO

BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202133750_Devices'
)
BEGIN
    CREATE TABLE [chat].[Devices] (
        [Id] uniqueidentifier NOT NULL,
        [TenantId] int NOT NULL,
        [UserId] int NOT NULL,
        [Platform] nvarchar(16) NOT NULL,
        [FcmToken] nvarchar(512) NOT NULL,
        [PushNode] nvarchar(64) NOT NULL,
        [PushSecret] nvarchar(64) NOT NULL,
        [CreatedAt] datetime2 NOT NULL,
        [UpdatedAt] datetime2 NOT NULL,
        [LastPushAt] datetime2 NULL,
        CONSTRAINT [PK_Devices] PRIMARY KEY ([Id]),
        CONSTRAINT [FK_Devices_Tenants_TenantId] FOREIGN KEY ([TenantId]) REFERENCES [chat].[Tenants] ([Id])
    );
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202133750_Devices'
)
BEGIN
    CREATE UNIQUE INDEX [IX_Devices_FcmToken] ON [chat].[Devices] ([FcmToken]);
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202133750_Devices'
)
BEGIN
    CREATE UNIQUE INDEX [IX_Devices_PushNode] ON [chat].[Devices] ([PushNode]);
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202133750_Devices'
)
BEGIN
    CREATE INDEX [IX_Devices_TenantId_UserId] ON [chat].[Devices] ([TenantId], [UserId]);
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202133750_Devices'
)
BEGIN
    INSERT INTO [chat].[__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261202133750_Devices', N'10.0.16');
END;

COMMIT;
GO

BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202145137_ContactRuleSource'
)
BEGIN
    ALTER TABLE [chat].[ContactRules] ADD [Source] nvarchar(16) NOT NULL DEFAULT N'admin';
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202145137_ContactRuleSource'
)
BEGIN
    INSERT INTO [chat].[__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261202145137_ContactRuleSource', N'10.0.16');
END;

COMMIT;
GO

BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202145447_ContactRuleSourceLength'
)
BEGIN
    DECLARE @var nvarchar(max);
    SELECT @var = QUOTENAME([d].[name])
    FROM [sys].[default_constraints] [d]
    INNER JOIN [sys].[columns] [c] ON [d].[parent_column_id] = [c].[column_id] AND [d].[parent_object_id] = [c].[object_id]
    WHERE ([d].[parent_object_id] = OBJECT_ID(N'[chat].[ContactRules]') AND [c].[name] = N'Source');
    IF @var IS NOT NULL EXEC(N'ALTER TABLE [chat].[ContactRules] DROP CONSTRAINT ' + @var + ';');
    ALTER TABLE [chat].[ContactRules] ALTER COLUMN [Source] nvarchar(32) NOT NULL;
    ALTER TABLE [chat].[ContactRules] ADD DEFAULT N'admin' FOR [Source];
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261202145447_ContactRuleSourceLength'
)
BEGIN
    INSERT INTO [chat].[__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261202145447_ContactRuleSourceLength', N'10.0.16');
END;

COMMIT;
GO

BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261203090821_ConversationClears'
)
BEGIN
    CREATE TABLE [chat].[ConversationClears] (
        [TenantId] int NOT NULL,
        [UserId] int NOT NULL,
        [ConversationType] nvarchar(16) NOT NULL,
        [ConversationId] nvarchar(64) NOT NULL,
        [ClearedAt] datetime2 NOT NULL,
        CONSTRAINT [PK_ConversationClears] PRIMARY KEY ([TenantId], [UserId], [ConversationType], [ConversationId]),
        CONSTRAINT [FK_ConversationClears_Users_TenantId_UserId] FOREIGN KEY ([TenantId], [UserId]) REFERENCES [chat].[Users] ([TenantId], [UserId])
    );
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261203090821_ConversationClears'
)
BEGIN
    INSERT INTO [chat].[__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261203090821_ConversationClears', N'10.0.16');
END;

COMMIT;
GO

BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261204084745_UserRepresentativeId'
)
BEGIN
    ALTER TABLE [chat].[Users] ADD [RepresentativeId] int NULL;
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261204084745_UserRepresentativeId'
)
BEGIN
    INSERT INTO [chat].[__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261204084745_UserRepresentativeId', N'10.0.16');
END;

COMMIT;
GO

BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261204105053_GroupPhoto'
)
BEGIN
    ALTER TABLE [chat].[Groups] ADD [PhotoPath] nvarchar(1024) NULL;
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261204105053_GroupPhoto'
)
BEGIN
    INSERT INTO [chat].[__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261204105053_GroupPhoto', N'10.0.16');
END;

COMMIT;
GO

BEGIN TRANSACTION;
IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261205162503_AttachmentPathIndex'
)
BEGIN
    DECLARE @var1 nvarchar(max);
    SELECT @var1 = QUOTENAME([d].[name])
    FROM [sys].[default_constraints] [d]
    INNER JOIN [sys].[columns] [c] ON [d].[parent_column_id] = [c].[column_id] AND [d].[parent_object_id] = [c].[object_id]
    WHERE ([d].[parent_object_id] = OBJECT_ID(N'[chat].[Attachments]') AND [c].[name] = N'Path');
    IF @var1 IS NOT NULL EXEC(N'ALTER TABLE [chat].[Attachments] DROP CONSTRAINT ' + @var1 + ';');
    ALTER TABLE [chat].[Attachments] ALTER COLUMN [Path] nvarchar(400) NOT NULL;
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261205162503_AttachmentPathIndex'
)
BEGIN
    CREATE INDEX [IX_Attachments_Path] ON [chat].[Attachments] ([Path]);
END;

IF NOT EXISTS (
    SELECT * FROM [chat].[__EFMigrationsHistory]
    WHERE [MigrationId] = N'20261205162503_AttachmentPathIndex'
)
BEGIN
    INSERT INTO [chat].[__EFMigrationsHistory] ([MigrationId], [ProductVersion])
    VALUES (N'20261205162503_AttachmentPathIndex', N'10.0.16');
END;

COMMIT;
GO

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
    VALUES (N'20261208124645_TenantSettingsAndBlock', N'10.0.16');
END;

COMMIT;
GO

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

