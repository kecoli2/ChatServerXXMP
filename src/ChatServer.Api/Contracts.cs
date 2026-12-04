namespace ChatServer.Api;

public record SessionResponse(string Jid, string Token, DateTime ExpiresAt, string WebSocketUrl, string Domain, string MucDomain, string? XmppHost, int XmppPort);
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

public record DeviceRegisterRequest(string Platform, string FcmToken);
public record DeviceRegisterResponse(Guid Id, string PushJid, string Node, string Secret);
public record DeviceDto(Guid Id, string Platform, DateTime CreatedAt, DateTime? LastPushAt);
