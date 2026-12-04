# Üretim kurulumu

Bu paket tek bir Linux VM üzerinde Docker Compose ile çalışacak şekilde hazırlandı (örn. Azure VM). Başka bir hedef (Container Apps, AKS) seçilirse aynı imajlar ve ayarlar kullanılır, ağ ve sır yönetimi o platforma göre uyarlanır.

```
İnternet ──443──► nginx ──/ws──────► ejabberd ──► PostgreSQL (konteyner, ağ içi)
   │                  └─/chat,/admin─► Chat API ──► SQL Server (şema: chat)
   └──5222 (STARTTLS zorunlu)───────► ejabberd
```

Dışarıya yalnızca 80 (HTTPS'e yönlendirir), 443 ve 5222 açılır. PostgreSQL, ejabberd REST (5281), push bileşeni (5347) ve API (8080) yalnızca iç ağdadır.

## Önkoşullar

| Gereken | Not |
|---|---|
| DNS | `chat.<alan-adı>` A kaydı VM'in genel IP'sine |
| Güvenlik duvarı (NSG) | 80, 443, 5222 gelen; VM'den SQL Server'a (1433) giden |
| TLS sertifikası | `fullchain.pem` ve `privkey.pem` tek bir dizinde (`TLS_CERT_DIR`). ejabberd kullanıcısı (uid 9000) `privkey.pem`'i okuyabilmeli |
| `jwt.key` | `{"kty":"oct","alg":"HS256","k":"<JWT_HS256_SECRET>"}` (aynı değer `.env.prod` içinde de olmalı) |
| FCM servis hesabı | Firebase servis hesabı JSON dosyası (`FCM_SERVICE_ACCOUNT_FILE`) |
| SQL Server | Boş bir veritabanı ve yetkili kullanıcı; sunucu güvenlik duvarında VM'in çıkış IP'si izinli |

## İlk kurulum

1. İmajları derle (veya bir registry'den çek): `docker build -t chatserver-api:<sürüm> src/ChatServer.Api` ve `docker build -t chatserver-ejabberd:<sürüm> ejabberd`. `.env.prod` içindeki `API_IMAGE` ve `EJABBERD_IMAGE` değerlerini bu etiketlere ayarla. ejabberd imajı, sabit özetli resmi imaja `ejabberd/modules` altındaki modülleri derleyip ekler (geri alma yetki denetimi); resmi imajı doğrudan kullanmayın.
2. `deploy/.env.prod.example` dosyasını `deploy/.env.prod` olarak kopyalayıp doldur. Bu dosya repoya girmez.
3. SQL Server'da şemayı kur: `deploy/chatapi-schema.sql` betiğini çalıştır. Betik tekrar çalıştırmaya dayanıklıdır (idempotent). Uygulama kullanıcısının `chat` şemasını ve tabloları oluşturma yetkisi gerekir.
4. Yığını başlat:
   ```
   docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env.prod up -d
   ```
5. Doğrula: `docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env.prod ps` (hepsi `healthy`), `https://<alan-adı>/chat/contacts` 401 dönmeli.
6. İlk tenant ve kullanıcıları `/admin/*` uçlarıyla oluştur. Admin uçları yalnızca `ADMIN_ALLOW_CIDR` içindeki adreslerden erişilebilir (varsayılan yalnızca VM'in kendisi) ve `X-Admin-Key` ister.

API üretim modunda hatalı yapılandırmayla **başlamaz**: sır uzunlukları, `localhost` alan adları, `wss://` adresi ve `Database:AutoMigrate` kapalı olması kontrol edilir. Eksikler başlangıçta tek tek listelenir.

## Sabit iç adlar

- Push bileşeni `push.chat.internal` adıyla ejabberd'e bağlanır. Bu ad gerçek bir DNS adı değildir, yalnızca ejabberd içinde yönlendirilir; `XMPP_DOMAIN`'den bağımsızdır. (ejabberd `hosts` sözlüğünde anahtar olarak makro genişletmez, bu yüzden sabit tutuldu.)
- Grup odaları `conference.<alan-adı>` altında oluşur.

## Güvenlik özeti

- Tüm dış trafik TLS ile: 443'te nginx (TLS 1.2/1.3, HSTS), 5222'de STARTTLS zorunlu (TLS öncesi kimlik doğrulama sunulmaz).
- `/admin/*` yalnızca izinli CIDR'den; `/health/*` ve diğer her yol dışarıya kapalı (404).
- İstek gövdesi 64 KB ile sınırlı, nginx'te IP başına hız sınırı, API'de kullanıcı başına hız sınırı (`RateLimit` ayarları).
- API ve ejabberd REST iç ağda; ejabberd REST yalnızca özel ağ aralıklarından çağrılabilir.
- Konteynerler root olmayan kullanıcıyla çalışır (API); imajlar özetle (digest) sabitlenmiştir.

## Operasyon

**İzleme:** her konteynerin sağlık denetimi vardır (`docker compose ps`). Bağımlılıkların durumu iç ağdan `http://api:8080/health/ready` ile alınır (veritabanları ve ejabberd). Loglar JSON'dur: `docker compose logs api`.

**Yedekleme:**
- ejabberd verisi (mesaj arşivi, odalar): `docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env.prod exec -T postgres pg_dump -U chat_app chatdb | gzip > chatdb-$(date +%F).sql.gz`
- ChatApi verisi SQL Server'dadır; yedekleme o sunucunun (Azure SQL) yedek ilkesine tabidir.

**Güncelleme:** yeni imajı derle, `API_IMAGE` (modül veya ejabberd değiştiyse `EJABBERD_IMAGE`) etiketini değiştir, yeni migration varsa `chatapi-schema.sql` dosyasını yeniden üretip (`dotnet ef migrations script --idempotent`) çalıştır, ardından `up -d`.

`user_mucsub_from_muc_archive` kapalıyken veri yazılmış bir kuruluma açılırsa eski grup mesajları iki kez görünür; üyelerdeki eski grup kopyalarını bir kez silin (geri alınamaz, oda geçmişi durur):
`DELETE FROM archive WHERE username NOT LIKE '%@%' AND bare_peer LIKE '%@conference.%' AND xml LIKE '%urn:xmpp:mucsub:nodes:messages%';`

**Sır döndürme:**
- `JWT_HS256_SECRET`: `.env.prod` ve `jwt.key` birlikte değiştirilip ejabberd ile API yeniden başlatılır. Açık istemci oturumlarının XMPP token'ları (60 dk) geçersiz olur, istemciler yeni token alıp yeniden bağlanır.
- `PUSH_COMPONENT_SECRET`, `ADMIN_API_KEY`, `REPZONE_JWT_SIGNING_KEY`: `.env.prod` güncellenip ilgili servisler yeniden başlatılır. `REPZONE_JWT_SIGNING_KEY`, Repzone backend'in `JWTSecret` değeriyle aynı olmalıdır.

## Ölçekleme ve sınırlar

- Tek ejabberd düğümü ve tek PostgreSQL. Kümeleme bu pakette yok.
- API birden fazla örnek çalıştırılırsa push bileşeni yalnızca birinde açık olmalı (diğerlerinde `PUSH_COMPONENT_ENABLED=false`). Retention işi çok örnekte güvenlidir (veritabanı kilidi).
- Grup üye sınırı `Chat:MaxGroupMembers` ile API'de zorlanır.

## Bu pakette olmayanlar

- Sertifika yenileme otomasyonu (certbot vb.).
- Key Vault entegrasyonu; sırlar şu an ortam dosyasından gelir. Dosyanın izinlerini kısıtla veya Azure Key Vault'tan çalışma anında üret.
- Asimetrik JWT (JWKS): Repzone backend HS256 kullandığı sürece API aynı simetrik anahtarı bilmek zorundadır.
- İzleme ve alarm altyapısı, log toplama.
- CDN önbelleğinin temizlenmesi. (Depodan sohbet eki silme `CDN_STORAGE_*` ayarlarıyla açılır; bkz. ana `README.md`.)
