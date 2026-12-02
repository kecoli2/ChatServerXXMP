using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace ChatServer.Api.Endpoints;

public static class DevEndpoints
{
    public static void Map(WebApplication app)
    {
        var g = app.MapGroup("/dev");
        g.MapGet("/config", Config);
        g.MapPost("/repzone/login", Login);
    }

    private static IResult Config(IOptions<RepzoneApiOptions> api, IOptions<ChatOptions> chat, IOptions<RepzoneAuthOptions> auth) =>
        Results.Ok(new
        {
            repzoneApiConfigured = !string.IsNullOrWhiteSpace(api.Value.BaseUrl),
            repzoneApiBaseUrl = api.Value.BaseUrl,
            autoProvision = api.Value.AutoProvision,
            xmppDomain = chat.Value.XmppDomain,
            acceptedIssuers = auth.Value.IssuerList,
            acceptedAudiences = auth.Value.AudienceList
        });

    private static async Task<IResult> Login(
        DevLoginRequest req, IHttpClientFactory factory, IOptions<RepzoneApiOptions> api,
        IOptions<RepzoneAuthOptions> auth, CancellationToken ct)
    {
        var o = api.Value;
        if (string.IsNullOrWhiteSpace(o.BaseUrl))
            return Results.Json(new { error = "repzone_api_not_configured" }, statusCode: StatusCodes.Status503ServiceUnavailable);

        var payload = JsonSerializer.Serialize(new
        {
            Email = req.Email,
            Password = req.Password,
            UniqueId = Guid.NewGuid().ToString(),
            UseHashing = false
        });
        using var http = factory.CreateClient();
        http.Timeout = TimeSpan.FromSeconds(20);
        using var request = new HttpRequestMessage(HttpMethod.Post, o.BaseUrl.TrimEnd('/') + "/" + o.LoginPath.TrimStart('/'))
        {
            Content = new StringContent(payload, Encoding.UTF8, "application/json")
        };
        request.Headers.TryAddWithoutValidation("Accept", "application/json");
        request.Headers.TryAddWithoutValidation("X-Platform", o.PlatformHeader.ToString());
        request.Headers.TryAddWithoutValidation("X-Platform-Version", o.AppVersion);

        HttpResponseMessage response;
        try
        {
            response = await http.SendAsync(request, ct);
        }
        catch (HttpRequestException ex)
        {
            return Results.Json(new { error = "repzone_api_unreachable", detail = ex.Message }, statusCode: StatusCodes.Status502BadGateway);
        }

        using (response)
        {
            var text = await response.Content.ReadAsStringAsync(ct);
            if (!response.IsSuccessStatusCode)
                return Results.Json(new { error = "login_failed", status = (int)response.StatusCode, detail = ErrorMessage(text) }, statusCode: StatusCodes.Status401Unauthorized);

            try
            {
                using var doc = JsonDocument.Parse(text);
                var root = doc.RootElement;
                var tokenResponse = Find(root, "TokenResponse");
                var accessToken = tokenResponse is { ValueKind: JsonValueKind.Object } t ? Str(t, "AccessToken") : null;
                if (string.IsNullOrEmpty(accessToken))
                    return Results.Json(new { error = "login_failed", detail = ErrorMessage(text) ?? "no access token in response" }, statusCode: StatusCodes.Status401Unauthorized);

                var fullName = $"{Str(root, "FirstName")} {Str(root, "LastName")}".Trim();
                return Results.Ok(new
                {
                    accessToken,
                    userId = Str(root, "UserId"),
                    tenantId = Str(root, "TenantId"),
                    fullName = fullName.Length > 0 ? fullName : req.Email,
                    check = await DiagnoseAsync(accessToken, auth.Value)
                });
            }
            catch (JsonException)
            {
                return Results.Json(new { error = "login_failed", detail = "unexpected response" }, statusCode: StatusCodes.Status502BadGateway);
            }
        }
    }

    private static async Task<object> DiagnoseAsync(string token, RepzoneAuthOptions auth)
    {
        var handler = new JsonWebTokenHandler();
        string? issuer = null, audience = null;
        DateTime? expires = null;
        var claimNames = new List<string>();
        if (handler.CanReadToken(token))
        {
            var jwt = handler.ReadJsonWebToken(token);
            issuer = jwt.Issuer;
            audience = jwt.Audiences.FirstOrDefault();
            expires = jwt.ValidTo == DateTime.MinValue ? null : jwt.ValidTo;
            claimNames = jwt.Claims.Select(c => c.Type).Distinct().ToList();
        }

        var signatureValid = false;
        if (!string.IsNullOrWhiteSpace(auth.SigningKey))
        {
            var result = await handler.ValidateTokenAsync(token, new TokenValidationParameters
            {
                ValidateIssuer = false,
                ValidateAudience = false,
                ValidateLifetime = false,
                ValidateIssuerSigningKey = true,
                IssuerSigningKey = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(auth.SigningKey))
            });
            signatureValid = result.IsValid;
        }

        var issuers = auth.IssuerList;
        var audiences = auth.AudienceList;
        return new
        {
            signatureValid,
            issuer,
            issuerAccepted = issuers.Length == 0 || (issuer is not null && issuers.Contains(issuer, StringComparer.Ordinal)),
            audience,
            audienceAccepted = audiences.Length == 0 || (audience is not null && audiences.Contains(audience, StringComparer.Ordinal)),
            acceptedIssuers = issuers,
            acceptedAudiences = audiences,
            expiresAt = expires,
            hasUserIdClaim = claimNames.Contains(auth.UserIdClaim),
            hasTenantIdClaim = claimNames.Contains(auth.TenantIdClaim),
            claimNames
        };
    }

    private static string? ErrorMessage(string text)
    {
        try
        {
            using var doc = JsonDocument.Parse(text);
            var errors = Find(doc.RootElement, "Errors");
            if (errors is { ValueKind: JsonValueKind.Array } arr)
            {
                var messages = arr.EnumerateArray().Select(e => Str(e, "Message")).Where(m => !string.IsNullOrEmpty(m));
                var joined = string.Join("; ", messages);
                if (joined.Length > 0) return joined;
            }
            return Str(doc.RootElement, "Message");
        }
        catch (JsonException)
        {
            return null;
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
