using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace ChatServer.Api.Services;

public sealed class XmppTokenService(IOptions<EjabberdOptions> ejabberd, IOptions<ChatOptions> chat)
{
    private readonly JsonWebTokenHandler _handler = new();

    public (string Token, DateTime ExpiresAt) Issue(string jid)
    {
        var secret = ejabberd.Value.JwtSecret;
        if (string.IsNullOrWhiteSpace(secret))
            throw new InvalidOperationException("Ejabberd:JwtSecret is not configured");

        var now = DateTime.UtcNow;
        var expires = now.AddMinutes(chat.Value.XmppTokenMinutes);
        var key = new SymmetricSecurityKey(Base64UrlEncoder.DecodeBytes(secret));
        var descriptor = new SecurityTokenDescriptor
        {
            Claims = new Dictionary<string, object> { ["jid"] = jid },
            IssuedAt = now,
            NotBefore = now,
            Expires = expires,
            SigningCredentials = new SigningCredentials(key, SecurityAlgorithms.HmacSha256)
        };
        return (_handler.CreateToken(descriptor), expires);
    }
}
