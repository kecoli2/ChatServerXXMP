using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;

namespace ChatServer.Api.Endpoints;

public static class DevEndpoints
{
    public static void Map(WebApplication app)
    {
        var g = app.MapGroup("/dev");
        g.MapGet("/config", Config);
        g.MapPost("/repzone/login", Login);
    }

    private static IResult Config(IOptions<RepzoneApiOptions> api, IOptions<ChatOptions> chat) =>
        Results.Ok(new
        {
            repzoneApiConfigured = !string.IsNullOrWhiteSpace(api.Value.BaseUrl),
            autoProvision = api.Value.AutoProvision,
            xmppDomain = chat.Value.XmppDomain
        });

    private static async Task<IResult> Login(
        DevLoginRequest req, IHttpClientFactory factory, IOptions<RepzoneApiOptions> api, CancellationToken ct)
    {
        var o = api.Value;
        if (string.IsNullOrWhiteSpace(o.BaseUrl))
            return Results.Json(new { error = "repzone_api_not_configured" }, statusCode: StatusCodes.Status503ServiceUnavailable);

        var payload = JsonSerializer.Serialize(new { Email = req.Email, Password = req.Password, UseHashing = false });
        using var http = factory.CreateClient();
        http.Timeout = TimeSpan.FromSeconds(15);
        using var content = new StringContent(payload, Encoding.UTF8, "application/json");

        HttpResponseMessage response;
        try
        {
            response = await http.PostAsync(o.BaseUrl.TrimEnd('/') + "/" + o.LoginPath.TrimStart('/'), content, ct);
        }
        catch (HttpRequestException ex)
        {
            return Results.Json(new { error = "repzone_api_unreachable", detail = ex.Message }, statusCode: StatusCodes.Status502BadGateway);
        }

        using (response)
        {
            var text = await response.Content.ReadAsStringAsync(ct);
            if (!response.IsSuccessStatusCode)
                return Results.Json(new { error = "login_failed", status = (int)response.StatusCode }, statusCode: StatusCodes.Status401Unauthorized);

            try
            {
                using var doc = JsonDocument.Parse(text);
                var root = doc.RootElement;
                var tokenResponse = Find(root, "TokenResponse");
                var accessToken = tokenResponse is { ValueKind: JsonValueKind.Object } t ? Str(t, "AccessToken") : null;
                if (string.IsNullOrEmpty(accessToken))
                    return Results.Json(new { error = "login_failed", detail = "no access token in response" }, statusCode: StatusCodes.Status401Unauthorized);

                var fullName = $"{Str(root, "FirstName")} {Str(root, "LastName")}".Trim();
                return Results.Ok(new
                {
                    accessToken,
                    userId = Str(root, "UserId"),
                    tenantId = Str(root, "TenantId"),
                    fullName = fullName.Length > 0 ? fullName : req.Email
                });
            }
            catch (JsonException)
            {
                return Results.Json(new { error = "login_failed", detail = "unexpected response" }, statusCode: StatusCodes.Status502BadGateway);
            }
        }
    }

    private static JsonElement? Find(JsonElement obj, string name)
    {
        if (obj.ValueKind != JsonValueKind.Object) return null;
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
}
