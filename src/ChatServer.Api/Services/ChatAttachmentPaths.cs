using System.Text.RegularExpressions;

namespace ChatServer.Api.Services;

public static partial class ChatAttachmentPaths
{
    private static readonly HashSet<string> ImageExtensions = new(StringComparer.OrdinalIgnoreCase)
        { "jpg", "jpeg", "png", "gif", "webp", "heic" };

    [GeneratedRegex(@"\A(?<tenant>[0-9]{1,10})/OperationalData/Chat/[A-Za-z0-9_-]{8,100}\.(?<ext>(?i:jpg|jpeg|png|gif|webp|heic|mp4|mov|3gp|m4a|aac|mp3|ogg|pdf|doc|docx|xls|xlsx|csv))\z",
        RegexOptions.CultureInvariant)]
    private static partial Regex ChatPath();

    public static string Normalize(string? path) => (path ?? "").Trim().TrimStart('/');

    public static bool IsOwnedByTenant(int tenantId, string path)
    {
        var match = ChatPath().Match(path);
        return match.Success && match.Groups["tenant"].Value == tenantId.ToString();
    }

    public static bool IsImage(string path)
    {
        var match = ChatPath().Match(path);
        return match.Success && ImageExtensions.Contains(match.Groups["ext"].Value);
    }
}
