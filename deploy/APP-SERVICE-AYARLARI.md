# Repzone Chat API — App Service ayarları

Kaynak: `repzone-chat-api` (West Europe). Bu belgede **hiçbir şifre/sır değeri yoktur**; sır olan satırlarda değerin nereden alınacağı yazar. Sırları e-posta/sohbetle değil, güvenli kanaldan (Key Vault, parola yöneticisi) paylaşın.

Ayarlar girilmeden API canlı ortamda **açılmaz**: başlangıçta eksik/hatalı ayarları listeleyip durur (Log stream'de görünür).

## 1. Genel ayarlar (Configuration → General settings)

| Ayar | Değer |
|---|---|
| Stack | .NET 10 |
| Always On | **On** (gece çalışan temizlik işi için şart) |
| HTTPS Only | On |
| Minimum TLS | 1.2 |
| Web sockets | Off (gerekmiyor) |
| ARR affinity | Off |
| Health check yolu (Monitoring → Health check) | `/health/live` — `/health/ready` **kullanmayın**, ejabberd düşünce API'yi gereksiz yeniden başlatır |

## 2. Ölçek (Scale out)

- Örnek sayısı: **1**, otomatik ölçekleme **kapalı**. API, ejabberd'ye tek bir kalıcı push bağlantısı açar; birden çok örnek aynı anda bağlanırsa bildirimler bozulur.
- Plan en az **Basic (B1)** olmalı (Always On ve VNet Integration için).

## 3. Ağ (Networking)

- **VNet Integration**: ejabberd VM'inin (`ChatWorkerVm`, kaynak grubu `ThirdPartyResourceGroup`) bulunduğu sanal ağa bağlanın. Bu ağda App Service'e ayrılmış boş bir alt ağ gerekir (en az /28, örn. `172.16.1.0/27`; `Microsoft.Web/serverFarms` için delege edilir). VM'in alt ağı (`172.16.0.0/24`) kullanılamaz. Sanal ağın adres aralığı bu alt ağı kapsamıyorsa önce aralık genişletilir.
- API, ejabberd'ye VM'in **özel IP'si** üzerinden 5281 ve 5347 portlarından bağlanır. VM'in NSG'sinde bu iki port **yalnız bu alt ağın adres aralığına** açılır, internete açılmaz.
- **Outbound IP addresses** (Properties → *Additional Outbound IP Addresses*) listesindeki adreslerin tamamı:
  - Azure SQL sunucusunun güvenlik duvarına,
  - `jabberchatdb` PostgreSQL sunucusunun güvenlik duvarına eklenir.
  - "Allow Azure services…" seçeneği **açılmaz**.

## 4. Uygulama ayarları (Configuration → Application settings)

`<VM_OZEL_IP>`: ejabberd VM'inin (`ChatWorkerVm`) özel IP adresi: **`172.16.0.4`** (VM alt ağı `172.16.0.0/24`).

| Ad | Değer | Sır? |
|---|---|---|
| `ASPNETCORE_ENVIRONMENT` | `Production` | |
| `ConnectionStrings__ChatApi` | Azure SQL `RepzoneChatDb` bağlantı cümlesi, `chat_api` kullanıcısıyla (biçim: `VERITABANI-KURULUM.md` B2) | **Evet** |
| `ConnectionStrings__ChatDb` | `Host=<pg-sunucu>.postgres.database.azure.com;Port=5432;Database=chatdb;Username=chat_app;Password=<chat_app şifresi>;SslMode=Require` — port **5432** olmalı (6432/PgBouncer değil) | **Evet** |
| `Ejabberd__ApiBaseUrl` | `http://<VM_OZEL_IP>:5281/api` | |
| `Ejabberd__JwtSecret` | En az 32 karakter rastgele değer. **VM'deki `jwt.key` ile aynı** olmalı | **Evet** |
| `RepzoneAuth__SigningKey` | Repzone backend'in `JWTSecret` değeri (aynısı) | **Evet** |
| `RepzoneAuth__Issuer` | `https://portal.repzone.com` | |
| `RepzoneAuth__Audience` | `https://portal.repzone.com` | |
| `RepzoneApi__BaseUrl` | Repzone API'nin kök adresi (kişi listesi `/api/Auth/Info/ChatMember` buradan çekilir) | |
| `RepzoneApi__AutoProvision` | `true` | |
| `Admin__ApiKey` | En az 24 karakter rastgele değer | **Evet** |
| `Chat__XmppDomain` | `chat.repzone.com` | |
| `Chat__MucDomain` | `conference.chat.repzone.com` | |
| `Chat__XmppHost` | `chat.repzone.com` | |
| `Chat__XmppPort` | `5222` | |
| `Chat__WebSocketUrl` | `wss://chat.repzone.com/ws` | |
| `Push__Component__Enabled` | `true` | |
| `Push__Component__Host` | `<VM_OZEL_IP>` | |
| `Push__Component__Port` | `5347` | |
| `Push__Component__Domain` | `push.chat.internal` (sabit ad, DNS kaydı gerekmez) | |
| `Push__Component__Secret` | En az 16 karakter rastgele değer. **VM'deki `PUSH_COMPONENT_SECRET` ile aynı** olmalı | **Evet** |
| `Push__Fcm__ServiceAccountJson` | Firebase servis hesabı JSON dosyasının **tam içeriği** (tek satır olabilir) | **Evet** |
| `CdnStorage__Mode` | `dryrun` (ilk haftalarda yalnız loglar; silmeye geçince `delete`) | |
| `CdnStorage__ConnectionString` | Ek dosyalarının bulunduğu Storage hesabının bağlantı cümlesi | **Evet** |
| `CdnStorage__FilesContainer` | Dosya ekleri container adı | |
| `CdnStorage__ImagesContainer` | Görsel ekleri container adı | |
| `CdnStorage__ImagesRawContainer` | `image-raw` | |
| `Database__AutoMigrate` | `false` (şema elle kuruldu; `true` olursa API açılmaz) | |

Sır olanları doğrudan yazmak yerine Key Vault referansı olarak girmek tercih edilir: değer `@Microsoft.KeyVault(SecretUri=https://<kasa>.vault.azure.net/secrets/<ad>/)`, App Service'in managed identity'sine kasada *Key Vault Secrets User* rolü verilir.

Rastgele değer üretmek için (her biri ayrı üretilir; `Ejabberd__JwtSecret` base64url olmalı, bu komut öyle üretir): `openssl rand -base64 48 | tr '+/' '-_' | tr -d '='`

## 5. Yayın ve doğrulama

1. Ayarlar kaydedilir (App Service yeniden başlar), ardından API yayınlanır.
2. Log stream'de `Invalid production configuration` görünmemeli.
3. `https://repzone-chat-api.azurewebsites.net/health/live` → `200`.
4. `https://repzone-chat-api.azurewebsites.net/health/ready` → `200` ve `chatApiDb`, `chatDb`, `ejabberd` hepsi `ok`. Biri `fail` ise ilgili güvenlik duvarı/ağ adımına bakılır.
5. Token olmadan `POST /chat/session` → `401`.

## Ortak sırlar (VM ile eşleşmesi gerekenler)

| App Service | VM (`.env` / dosya) |
|---|---|
| `Ejabberd__JwtSecret` | `JWT_HS256_SECRET` ve `jwt.key` içindeki `k` alanı (aynı metin) |
| `Push__Component__Secret` | `PUSH_COMPONENT_SECRET` |
| `ConnectionStrings__ChatDb` içindeki `chat_app` şifresi | `CHAT_PG_PASSWORD` |
