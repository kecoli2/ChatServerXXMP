namespace ChatServer.Api.Data;

public class Tenant
{
    public int Id { get; set; }
    public string Name { get; set; } = "";
    public int RetentionDays { get; set; }
    public bool IsActive { get; set; } = true;
    public bool GroupsEnabled { get; set; } = true;
    /// <summary>null: Chat:MaxGroupMembers.</summary>
    public int? MaxGroupMembers { get; set; }
    public bool AttachmentsEnabled { get; set; } = true;
    /// <summary>null: sınır yok.</summary>
    public int? MaxAttachmentMb { get; set; }
    /// <summary>Studio destek hattı: tenant'ta UserId 0 olan ortak destek hesabı.</summary>
    public bool SupportEnabled { get; set; }
    /// <summary>null: Chat:SupportName.</summary>
    public string? SupportName { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime UpdatedAt { get; set; }
}

public class ChatUser
{
    public int TenantId { get; set; }
    public int UserId { get; set; }
    public string JidLocal { get; set; } = "";
    public string DisplayName { get; set; } = "";
    public string? Role { get; set; }
    public string? PhotoPath { get; set; }
    public int? RepresentativeId { get; set; }
    public bool IsActive { get; set; } = true;
    public bool XmppRegistered { get; set; }
    /// <summary>Yönetici engelledi: sohbete giremez, ejabberd hesabı ban'lı (ban_account).</summary>
    public DateTime? BlockedAt { get; set; }
    public string? BlockedReason { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime UpdatedAt { get; set; }
}

public class ContactRule
{
    public int TenantId { get; set; }
    public int UserId { get; set; }
    public int ContactUserId { get; set; }
    public string Source { get; set; } = "admin";
}

public class ChatGroup
{
    public Guid Id { get; set; }
    public int TenantId { get; set; }
    public string Name { get; set; } = "";
    public int OwnerUserId { get; set; }
    public string RoomName { get; set; } = "";
    public string? PhotoPath { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime? DeletedAt { get; set; }
    public List<GroupMember> Members { get; set; } = [];
}

public class GroupMember
{
    public Guid GroupId { get; set; }
    public int TenantId { get; set; }
    public int UserId { get; set; }
    public bool IsOwner { get; set; }
    public DateTime JoinedAt { get; set; }
    public ChatGroup Group { get; set; } = null!;
}

public class Attachment
{
    public Guid Id { get; set; }
    public int TenantId { get; set; }
    public int UploaderUserId { get; set; }
    public string Path { get; set; } = "";
    public string ConversationType { get; set; } = "";
    public string ConversationId { get; set; } = "";
    public long? SizeBytes { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime? ExpiredAt { get; set; }
    public DateTime? DeletedAt { get; set; }
    public int DeleteAttempts { get; set; }
    public string? LastError { get; set; }
}

/// <summary>
/// Destek kaydı: Studio'nun bir kullanıcıyla açtığı her destek konuşması. Kim açtı, kim üstlendi, kim kapattı,
/// süreler ve kullanıcının anket cevabı (1-5 yıldız + çözüldü mü). Mesaj içeriği burada tutulmaz.
/// </summary>
public class SupportTicket
{
    public Guid Id { get; set; }
    public int TenantId { get; set; }
    public int UserId { get; set; }
    public DateTime OpenedAt { get; set; }
    public int? OpenedById { get; set; }
    public string? OpenedByName { get; set; }
    public int? AssigneeId { get; set; }
    public string? AssigneeName { get; set; }
    public DateTime? AssignedAt { get; set; }
    public DateTime? ClosedAt { get; set; }
    public int? ClosedById { get; set; }
    public string? ClosedByName { get; set; }
    /// <summary>Kapatırken Studio'nun bildirdiği özet (konuşmayı gören taraf odur).</summary>
    public DateTime? FirstResponseAt { get; set; }
    public int InCount { get; set; }
    public int OutCount { get; set; }
    public string? Operators { get; set; }
    public bool RatingRequested { get; set; }
    public byte? Rating { get; set; }
    public bool? Resolved { get; set; }
    public string? RatingComment { get; set; }
    public DateTime? RatedAt { get; set; }
    public DateTime? RatingSkippedAt { get; set; }
}

public class ConversationClear
{
    public int TenantId { get; set; }
    public int UserId { get; set; }
    public string ConversationType { get; set; } = "";
    public string ConversationId { get; set; } = "";
    public DateTime ClearedAt { get; set; }
}

public class Device
{
    public Guid Id { get; set; }
    public int TenantId { get; set; }
    public int UserId { get; set; }
    public string Platform { get; set; } = "";
    public string FcmToken { get; set; } = "";
    public string PushNode { get; set; } = "";
    public string PushSecret { get; set; } = "";
    public DateTime CreatedAt { get; set; }
    public DateTime UpdatedAt { get; set; }
    public DateTime? LastPushAt { get; set; }
}
