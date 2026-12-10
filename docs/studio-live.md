# Studio "Saha İzleme" sözleşmesi (deneme)

Studio web, bir tenant'ın temsilcilerini XMPP PubSub üzerinden canlı izler. Studio API'de değişiklik yoktur.
Veri geçmişi tutulmaz: yalnız her temsilcinin son durumu ve sonrasında gelen canlı olaylar vardır.

## 1. Oturum

`POST {ChatApi}/studio/live/session`

Studio web bu isteği kendi adresinden (`/__chatapi/studio/live/session`) atar; portalın `web.config` yönlendirmesi
(geliştirmede Vite vekili) Chat API'ye iletir. Bu yüzden Chat API'de CORS ayarı yoktur.

- Başlık: `Authorization: Bearer <Studio oturum token'ı>`, `Content-Type: application/json`
- Gövde: `{ "tenantId": 250 }`

Chat API bu token ile Studio API `POST /api/v1/Studio/Chat/Settings/Get` (yol `Live__StudioCheckPath` ile değişir) çağrısını yapar. Yani `Chat.View` izni ve
tenant ataması gerekir. İleride ayrı bir `Live.View` iznine geçilecek.

Cevap `200`:

```json
{
  "jid": "t250live@chat.example.com",
  "token": "<XMPP parolası olarak kullanılır>",
  "expiresAt": "2026-12-10T12:00:00Z",
  "webSocketUrl": "wss://chat.example.com/ws",
  "domain": "chat.example.com",
  "service": "pubsub.chat.example.com",
  "itemId": "state",
  "tenantId": 250,
  "channels": [
    { "userId": 301, "representativeId": 5001, "displayName": "Ad Soyad", "role": "Representative",
      "photoPath": "/t/250/MasterData/Representative/a.jpg", "node": "live-<32 hex>" }
  ]
}
```

Hatalar: `401` (token yok/geçersiz; Studio'da oturum yenilenmeli), `403 forbidden` (izin ya da tenant yetkisi yok),
`404 tenant_unavailable` (tenant sohbette yok ya da kapalı), `429`, `502 studio_unavailable` / `chat_server_unavailable`,
`404` gövdesiz (özellik sunucuda kapalı).

`channels` yalnız sohbete en az bir kez girmiş, etkin ve engelsiz kullanıcıları içerir.
İlk çağrı kalabalık tenant'ta uzun sürebilir (1000 temsilcide ~10-15 sn).

## 2. Bağlanma

1. `webSocketUrl`'e XMPP istemcisiyle bağlan: kullanıcı = `jid`'in `@` öncesi, parola = `token`.
2. Bağlanınca `<presence/>` gönder. Abonelikleri sunucu yönetir; istemci subscribe istemez.
3. Her temsilcinin son durumu hemen, değişiklikler sonra `message` olayı olarak gelir. `node` ile `channels` eşleşir:

```xml
<message type="headline" from="pubsub.chat.example.com">
  <event xmlns="http://jabber.org/protocol/pubsub#event">
    <items node="live-...">
      <item id="state"><data xmlns="urn:repzone:live:0">{ JSON }</data></item>
    </items>
  </event>
</message>
```

4. Token bitmeden (ya da kopunca) oturum ucunu yeniden çağır; yeni temsilciler listeye böyle girer.
5. Aynı tenant'ta en çok 10 bağlantı olur; `conflict` / `replaced` hatasıyla kopunca otomatik yeniden bağlanma.

İzleme hesabıyla mesaj gönderilmez.

## 3. Durum JSON'u

Alan tanımı `mobile-integration.md` "Canlı izleme (deneme, PubSub)" bölümündedir. Üst alanlar:
`sentAt` (epoch ms), `location`, `visitProgress`, `summary[]`. Her alan eksik olabilir.

`location.dailyOperationType`: 0 ERROR, 1 LOGIN, 2 PAUSE, 3 LOGOUT, 4 OPERATION, 5 CONTINUE, 6 VISITSTART,
7 VISITFINISH, 8 DAYOFF. Ziyarette `location.description` `...|müşteriKodu|müşteriAdı` biçimindedir.

`summary[]` satırı: `customerProcessType` (1 belge, 2 tahsilat, 3 form, 4 demirbaş talebi), `subTypeName`,
`documentTypeGroup`, `processCount`, `totalAmount`, `lastProcessAt`. Aynı `subTypeName` durum alanları
(`stateType`, `syncStatus`) farklı olduğu için birden çok satırda gelebilir; ekranda toplanır.

## 4. Sunucu ayarları

| Ayar | Değer |
|---|---|
| `Live__Enabled` | varsayılan `true` (`appsettings.json`) |
| `Live__StudioApiBaseUrl` | varsayılan `https://repzone-mobile-api-dev.azurewebsites.net` |

ejabberd tarafında `mod_pubsub` bloğu gerekir (`deploy/ejabberd.prod.yml`).
