using ChatServer.Api.Data;

namespace ChatServer.Api.Services;

/// <summary>Tenant ayarından etkin kuralları çıkarır (boş değerler genel varsayılana düşer).</summary>
public static class TenantRules
{
    public static int MaxGroupMembers(Tenant tenant, ChatOptions o) => tenant.MaxGroupMembers ?? o.MaxGroupMembers;

    public static ChatSettingsDto ToSettings(Tenant tenant, ChatOptions o) => new(
        tenant.GroupsEnabled, MaxGroupMembers(tenant, o), tenant.AttachmentsEnabled, tenant.MaxAttachmentMb, tenant.RetentionDays);

    public const int MaxRetentionDays = 3650;
    public const int MaxAttachmentMbCeiling = 1024;

    /// <summary>Doğrulama hatası kodu; geçerliyse null.</summary>
    public static string? Validate(TenantSettingsUpdate req, ChatOptions o)
    {
        if (req.Name is { } n && (n.Trim().Length is 0 or > 200)) return "invalid_name";
        if (req.RetentionDays is < 1 or > MaxRetentionDays) return "invalid_retention_days";
        if (req.MaxGroupMembers is { } m && (m < 2 || m > o.MaxGroupMembersCeiling)) return "invalid_max_group_members";
        if (req.MaxAttachmentMb is { } a && (a < 1 || a > MaxAttachmentMbCeiling)) return "invalid_max_attachment_mb";
        return null;
    }
}
