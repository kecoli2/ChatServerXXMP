using System.Net.Http.Headers;
using System.Text.Json;
using Microsoft.Extensions.Options;

namespace ChatServer.Api.Services;

public sealed record DirectoryMember(int UserId, int? TenantId, string DisplayName, string? Role, string? PhotoPath, int? RepresentativeId);

public sealed class RepzoneDirectoryClient(
    HttpClient http, IOptions<RepzoneApiOptions> options, ILogger<RepzoneDirectoryClient> log)
{
    public async Task<List<DirectoryMember>?> GetTeamAsync(string bearer, CancellationToken ct, string? path = null)
    {
        var o = options.Value;
        if (string.IsNullOrWhiteSpace(o.BaseUrl)) return null;

        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, Combine(o.BaseUrl, path ?? o.TeamPath));
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearer);
            using var response = await http.SendAsync(request, ct);
            if (!response.IsSuccessStatusCode)
            {
                log.LogWarning("Repzone team request failed: {Status}", (int)response.StatusCode);
                return null;
            }

            using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
            if (doc.RootElement.ValueKind != JsonValueKind.Array) return null;

            var members = new List<DirectoryMember>();
            foreach (var item in doc.RootElement.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object) continue;
                var userId = Int(item, "UserId");
                if (userId is null or <= 0) continue;

                var first = Str(item, "FirstName");
                var last = Str(item, "LastName");
                var name = $"{first} {last}".Trim();
                var representativeId = Int(item, "RepresentativeId");
                members.Add(new DirectoryMember(
                    userId.Value,
                    Int(item, "TenantId"),
                    name.Length > 0 ? name : $"User {userId}",
                    Str(item, "Role"),
                    Str(item, "PhotoPath"),
                    representativeId > 0 ? representativeId : null));
            }
            return members;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            log.LogWarning("Repzone team request failed: {Message}", ex.Message);
            return null;
        }
    }

    private static string Combine(string baseUrl, string path) =>
        baseUrl.TrimEnd('/') + "/" + path.TrimStart('/');

    private static JsonElement? Find(JsonElement obj, string name)
    {
        foreach (var p in obj.EnumerateObject())
            if (string.Equals(p.Name, name, StringComparison.OrdinalIgnoreCase)) return p.Value;
        return null;
    }

    private static string? Str(JsonElement obj, string name)
    {
        var v = Find(obj, name);
        if (v is null || v.Value.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined) return null;
        return v.Value.ValueKind == JsonValueKind.String ? v.Value.GetString() : v.Value.GetRawText();
    }

    private static int? Int(JsonElement obj, string name)
    {
        var v = Find(obj, name);
        if (v is null) return null;
        if (v.Value.ValueKind == JsonValueKind.Number && v.Value.TryGetInt32(out var n)) return n;
        if (v.Value.ValueKind == JsonValueKind.String && int.TryParse(v.Value.GetString(), out var s)) return s;
        return null;
    }
}
