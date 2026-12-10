namespace ChatServer.Api;

public sealed class ChatOptions
{
    public string XmppDomain { get; set; } = "localhost";
    public string MucDomain { get; set; } = "conference.localhost";
    public string WebSocketUrl { get; set; } = "ws://localhost:5280/ws";
    public int XmppTokenMinutes { get; set; } = 60;
    public int MaxGroupMembers { get; set; } = 200;
    /// <summary>Tenant ayarında verilebilecek en büyük grup üye sınırı.</summary>
    public int MaxGroupMembersCeiling { get; set; } = 200;
    /// <summary>Destek hesabının varsayılan görünen adı (tenant SupportName boşsa).</summary>
    public string SupportName { get; set; } = "Repzone Destek";
    public int MaxGroupNameLength { get; set; } = 100;
    public int DefaultRetentionDays { get; set; } = 30;
    public string? XmppHost { get; set; }
    public int XmppPort { get; set; } = 5222;
}

public sealed class LiveOptions
{
    public bool Enabled { get; set; }
    public string TeamPath { get; set; } = "/api/Auth/Info/Team";
    public string? PubSubDomain { get; set; }
    public string? StudioApiBaseUrl { get; set; }
    public string StudioCheckPath { get; set; } = "/api/v1/Studio/Chat/Settings/Get";
}

public sealed class RepzoneApiOptions
{
    public string? BaseUrl { get; set; }
    public string LoginPath { get; set; } = "/api/Auth/Login";
    public string TeamPath { get; set; } = "/api/Auth/Info/ChatMember";
    public int CacheMinutes { get; set; } = 5;
    public bool AutoProvision { get; set; }
    public int PlatformHeader { get; set; }
    public string AppVersion { get; set; } = "1.14.0";
}

public sealed class DevOptions
{
    public bool Enabled { get; set; }
}

public sealed class EjabberdOptions
{
    public string ApiBaseUrl { get; set; } = "http://localhost:5281/api";
    public string JwtSecret { get; set; } = "";
}

public sealed class RepzoneAuthOptions
{
    public string? Authority { get; set; }
    public string? Issuer { get; set; }
    public string? Audience { get; set; }
    public string? SigningKey { get; set; }
    public string UserIdClaim { get; set; } = "UserId";
    public string TenantIdClaim { get; set; } = "TenantId";
    public string FullNameClaim { get; set; } = "FullName";
    public string RoleClaim { get; set; } = "Role";
    public string PhotoPathClaim { get; set; } = "PhotoPath";
    public string RepresentativeIdClaim { get; set; } = "RepresentativeId";

    public string[] IssuerList => Split(Issuer);
    public string[] AudienceList => Split(Audience);

    private static string[] Split(string? value) =>
        (value ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
}

public sealed class RetentionOptions
{
    public bool Enabled { get; set; } = true;
    public string RunAtUtc { get; set; } = "02:00";
    public int BatchSize { get; set; } = 5000;
    public int CdnMaxAttempts { get; set; } = 5;
    public int CdnBatchSize { get; set; } = 200;
}

public sealed class CdnStorageOptions
{
    public string Mode { get; set; } = "off";
    public string ConnectionString { get; set; } = "";
    public string FilesContainer { get; set; } = "";
    public string ImagesContainer { get; set; } = "";
    public string ImagesRawContainer { get; set; } = "";
    public string ImageBlobNames { get; set; } = "{path}";

    public bool IsDryRun => string.Equals(Mode, "dryrun", StringComparison.OrdinalIgnoreCase);
    public bool IsOff => !IsDryRun && !string.Equals(Mode, "delete", StringComparison.OrdinalIgnoreCase);

    public IReadOnlyList<(string Container, string Blob)> Targets(string path, bool image)
    {
        if (!image)
            return string.IsNullOrWhiteSpace(FilesContainer) ? [] : [(FilesContainer, path)];
        if (string.IsNullOrWhiteSpace(ImagesContainer) || string.IsNullOrWhiteSpace(ImagesRawContainer))
            return [];

        var templates = ImageBlobNames.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Where(t => t.Contains("{path}")).ToArray();
        var copies = (templates.Length == 0 ? ["{path}"] : templates).Select(t => (ImagesContainer, t.Replace("{path}", path)));
        return copies.Prepend((ImagesRawContainer, path)).Distinct().ToList();
    }
}

public sealed class PushComponentOptions
{
    public bool Enabled { get; set; } = true;
    public string Host { get; set; } = "localhost";
    public int Port { get; set; } = 5347;
    public string Domain { get; set; } = "push.localhost";
    public string Secret { get; set; } = "";
}

public sealed class FcmOptions
{
    public string? ProjectId { get; set; }
    public string? ServiceAccountJson { get; set; }
    public string? ServiceAccountJsonPath { get; set; }
    public string ApiBaseUrl { get; set; } = "https://fcm.googleapis.com";
}

public sealed class PushOptions
{
    public string DefaultTitle { get; set; } = "Repzone";
    public string DefaultBody { get; set; } = "Yeni mesaj";
    public int MaxDevicesPerUser { get; set; } = 10;
    public PushComponentOptions Component { get; set; } = new();
    public FcmOptions Fcm { get; set; } = new();
}

public sealed class RateLimitOptions
{
    public int ChatPerMinute { get; set; } = 600;
    public int SessionPerMinute { get; set; } = 60;
    public int AdminPerMinute { get; set; } = 120;
}

public sealed class AdminOptions
{
    public string ApiKey { get; set; } = "";
}
