namespace ChatServer.Api;

public record SessionResponse(string Jid, string Token, DateTime ExpiresAt, string WebSocketUrl, string Domain, string MucDomain, string? XmppHost, int XmppPort, ChatSettingsDto Settings);
/// <summary>Tenant'ın sohbet kuralları (mobil arayüzü buna göre gizler; API ayrıca zorlar).</summary>
public record ChatSettingsDto(bool GroupsEnabled, int MaxGroupMembers, bool AttachmentsEnabled, int? MaxAttachmentMb, int RetentionDays);
public record DevLoginRequest(string Email, string Password);
public record ContactDto(int UserId, int? RepresentativeId, string Jid, string DisplayName, string? Role, string? PhotoPath);

public record AttachmentRequest(string Path, string ConversationType, string ConversationId, long? SizeBytes);
public record AttachmentResponse(Guid Id);

public record CreateGroupRequest(string Name, List<int>? MemberUserIds);
public record AddMembersRequest(List<int>? UserIds);
public record ClearedConversationDto(string ConversationType, string ConversationId, string Jid, DateTime ClearedAt);
public record GroupPhotoRequest(string? Path);
public record GroupSummary(Guid Id, string Name, string RoomJid, int OwnerUserId, bool IsOwner, int MemberCount, string? PhotoPath);
public record GroupMemberDto(int UserId, string Jid, string DisplayName, bool IsOwner);
public record GroupDetail(Guid Id, string Name, string RoomJid, int OwnerUserId, bool IsOwner, List<GroupMemberDto> Members, string? PhotoPath);

public record TenantUpsert(string Name, int? RetentionDays, bool? IsActive);
public record UserUpsert(string DisplayName, string? Role, string? PhotoPath, bool? IsActive);
public record ContactsReplace(List<int>? ContactUserIds, bool Mutual = false);

/// <summary>PUT /admin/tenants/{id}/settings: tam değiştirme. MaxGroupMembers null = varsayılan, MaxAttachmentMb null = sınırsız.
/// SupportEnabled / SupportName null = değiştirme (bu alanları bilmeyen istemciler için).</summary>
public record TenantSettingsUpdate(
    string? Name, bool IsActive, int RetentionDays, bool GroupsEnabled, int? MaxGroupMembers,
    bool AttachmentsEnabled, int? MaxAttachmentMb, bool? SupportEnabled = null, string? SupportName = null);
public record TenantSettingsDto(
    int TenantId, string Name, bool IsActive, int RetentionDays, bool GroupsEnabled, int? MaxGroupMembers,
    bool AttachmentsEnabled, int? MaxAttachmentMb, int DefaultMaxGroupMembers, int MaxGroupMembersCeiling,
    int UserCount, int OnlineUserCount, int BlockedUserCount, DateTime? UpdatedAt,
    bool SupportEnabled, string SupportName, int SupportConversationCount);
public record SessionDto(string Resource, string Connection, string? Ip, string Status, string? StatusText, DateTime ConnectedAt);
public record OnlineUserDto(
    int UserId, int? RepresentativeId, string Jid, string DisplayName, string? Role, string? PhotoPath,
    List<string> Platforms, List<SessionDto> Sessions);
public record AdminUserDto(
    int UserId, int? RepresentativeId, string JidLocal, string Jid, string DisplayName, string? Role, string? PhotoPath,
    bool IsActive, bool XmppRegistered, bool Online, DateTime? BlockedAt, string? BlockedReason, DateTime CreatedAt);
public record BlockRequest(string? Reason);

/// <summary>Studio destek hattı oturumu: tarayıcı bu JID ve token ile doğrudan XMPP WebSocket'e bağlanır.</summary>
public record SupportSessionResponse(string Jid, string Token, DateTime ExpiresAt, string WebSocketUrl, string Domain, string DisplayName);
public record SupportConversationDto(
    int UserId, int? RepresentativeId, string Jid, string DisplayName, string? Role, string? PhotoPath,
    bool Online, bool IsActive, DateTime? BlockedAt,
    int TenantId = 0, Guid? TicketId = null, DateTime? OpenedAt = null, int? AssigneeId = null, string? AssigneeName = null);

/// <summary>Tek gelen kutusu satırı: tenant bilgisiyle birlikte açık destek konuşması.</summary>
public record SupportInboxItemDto(int TenantId, string TenantName, string SupportName, SupportConversationDto Conversation);

/// <summary>Studio operatörü (Studio API kendi oturumundan doldurur).</summary>
public record SupportOperatorRequest(int? OperatorId, string? OperatorName);
/// <summary>Kapatma: Studio'nun konuşmadan çıkardığı özet ve anket isteği.</summary>
public record SupportCloseRequest(
    int? OperatorId, string? OperatorName, int InCount = 0, int OutCount = 0, DateTime? FirstResponseAt = null,
    string[]? Operators = null, bool AskRating = true);

public record SupportTicketDto(
    Guid Id, int TenantId, string? TenantName, int UserId, string? UserName, DateTime OpenedAt, int? OpenedById, string? OpenedByName,
    int? AssigneeId, string? AssigneeName, DateTime? AssignedAt, DateTime? ClosedAt, int? ClosedById, string? ClosedByName,
    DateTime? FirstResponseAt, int InCount, int OutCount, string? Operators,
    bool RatingRequested, int? Rating, bool? Resolved, string? RatingComment, DateTime? RatedAt, DateTime? RatingSkippedAt);

/// <summary>Mobil: cevap bekleyen anket.</summary>
public record SupportRatingPendingDto(Guid TicketId, string SupportName, DateTime ClosedAt);
/// <summary>Mobil: anket cevabı. Skip = true ise yalnız "sorma" kaydı düşülür.</summary>
public record SupportRatingRequest(Guid TicketId, int? Stars, bool? Resolved, string? Comment, bool Skip = false);

public record DeviceRegisterRequest(string Platform, string FcmToken);
public record DeviceRegisterResponse(Guid Id, string PushJid, string Node, string Secret);
public record DeviceDto(Guid Id, string Platform, DateTime CreatedAt, DateTime? LastPushAt);

public record LivePublisherResponse(string Service, string Node, string ItemId);
public record LiveChannelDto(int UserId, int? RepresentativeId, string DisplayName, string Node);
public record LiveWatchResponse(string Service, string ItemId, List<LiveChannelDto> Channels);

public record StudioLiveRequest(int TenantId);

public record StudioLiveChannelDto(int UserId, int? RepresentativeId, string DisplayName, string? Role, string? PhotoPath, string Node);

public record StudioLiveResponse(
    string Jid, string Token, DateTime ExpiresAt, string WebSocketUrl, string Domain,
    string Service, string ItemId, int TenantId, List<StudioLiveChannelDto> Channels);
