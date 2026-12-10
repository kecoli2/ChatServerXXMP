# Mobil entegrasyon sözleşmesi

Bu belge RepzoneAir (KMP: Android + iOS) uygulamasının Chat sunucusuna nasıl bağlanacağını anlatır. Sunucu tarafı bu depoda hazırdır ve test edilmiştir; mobil tarafta yazılacak her şey burada tanımlıdır.

## 1. Genel bakış

- Mobil **iki sunucuyla** konuşur: mevcut Repzone API'si (değişmez) ve Chat API'si (yeni). İkisi de **aynı Bearer JWT**'yi kullanır: Repzone girişinden gelen token Chat API'ye aynen gönderilir.
- Mesajlaşma XMPP ile yapılır. Android'de **Smack**, iOS'ta **XMPPFramework** (TCP, port 5222). Web konsolu WebSocket kullanır, mobil kullanmaz.
- Chat API adresi uygulamada **elle girilebilen bir ayardır** (geliştirmede `http://<PC-IP>:5290`). XMPP adresi ve portu ayrıca girilmez, oturum yanıtından gelir.
- Mevcut `HttpClientFactory` PascalCase JSON kullanır, Chat API **camelCase** konuşur. Chat için ayrı bir `HttpClient` gerekir (kendi `baseUrl`, aynı `ITokenProvider`, camelCase).

```
Repzone giriş ─► token ─► POST /chat/session ─► {jid, token, xmppHost, xmppPort, ...}
                             │
                             └─► XMPP bağlan (SASL PLAIN: kullanıcı = JID yerel kısmı, parola = session.token)
```

## 2. REST (Chat API)

Başlık: `Authorization: Bearer <Repzone token>`. Hata gövdesi: `{ "error": "<kod>" }`.

### Oturum

`POST /chat/session` (gövde yok)

```json
{
  "jid": "t7u101@localhost",
  "token": "<xmpp-jwt>",
  "expiresAt": "2026-12-02T15:00:00Z",
  "webSocketUrl": "ws://192.168.1.20:5280/ws",
  "domain": "localhost",
  "mucDomain": "conference.localhost",
  "xmppHost": "192.168.1.20",
  "xmppPort": 5222,
  "settings": {
    "groupsEnabled": true,
    "maxGroupMembers": 50,
    "attachmentsEnabled": true,
    "maxAttachmentMb": null,
    "retentionDays": 30
  }
}
```

`token` 60 dakika geçerlidir. Her yeniden bağlanmadan önce (veya `expiresAt` yaklaşırken) yeni `POST /chat/session` alın.

### Tenant ayarları (`settings`)

Tenant yöneticisi Studio'dan sohbet kurallarını değiştirebilir. Her oturumda `settings` gelir; ayrıca `GET /chat/settings` aynı nesneyi döner. Arayüz buna uyar, sunucu da zorlar:

| Alan | Mobil ne yapar | Sunucu |
|---|---|---|
| `groupsEnabled: false` | "Grup oluştur" ve "Üye ekle"yi gizler. Mevcut gruplar çalışmaya devam eder (yazma, okuma, ayrılma, üye çıkarma). | `POST /chat/groups` ve üye ekleme `403 groups_disabled` |
| `maxGroupMembers` | Üye seçiminde sınır (sahip dahil) | `400 too_many_members` (`max` ile) |
| `attachmentsEnabled: false` | Ek, fotoğraf, video düğmelerini gizler; **yüklemeden önce** kontrol eder | `POST /chat/attachments` `403 attachments_disabled` |
| `maxAttachmentMb` | `null` = sınır yok. Daha büyük dosyayı yüklemeden reddeder | `400 attachment_too_large` (`maxMb` ile) |
| `retentionDays` | Bilgi amaçlı ("mesajlar N gün saklanır") | Bu günden eski mesajlar ve ekler gece silinir |

Yönetici ayrıca bir kullanıcının oturumunu düşürebilir (bağlantı `policy-violation` ile kapanır; istemci normal yeniden bağlanma akışına girer), kullanıcıyı engelleyebilir ya da tenant'ın sohbetini kapatabilir. Engelli kullanıcı ve kapalı tenant için `POST /chat/session` `403 chat_not_enabled` döner ve XMPP girişi reddedilir: istemci yeniden bağlanmayı bırakıp "Sohbet kullanımınıza kapalı" göstermelidir.

### Destek kişisi (Studio)

Tenant'ın destek hattı açıksa Studio operatörleri kullanıcıya ortak bir destek hesabıyla yazabilir. Mobil için bu sıradan bir kişidir:

- Konuşma Studio'dan açılınca kişi listesine eklenir: `GET /chat/contacts` içinde `userId: 0`, `jid: "t{tenant}u0@…"`, `displayName` tenant ayarındaki ad (varsayılan "Repzone Destek"), `photoPath` ve `representativeId` boş. Roster da Chat API tarafından güncellenir.
- Kişi listesinde olmayan bir JID'den mesaj gelirse `GET /chat/contacts?refresh=true` ile listeyi yenileyin; destek kişisi böyle görünür.
- Mesajlar normal 1:1 sohbettir (alındı, okundu, yanıt, geri alma aynı). Studio mesaja `<operator xmlns="urn:repzone:chat:support" …/>` ekler; **mobil bunu yok sayar**, gönderen her zaman destek kişisidir.
- `userId: 0` için temsilci işlemleri (konum, ST kartı vb.) yoktur. Grup üyesi olarak seçtirmeyin: sunucu `403 member_not_allowed` döner.
- Studio **hattı** kapatınca kişi listeden düşer; geçmiş saklama süresi boyunca kalır.

#### Studio konuşmayı kapatınca (konuşma silinir + anket)

Studio "Konuşmayı kapat" deyince sunucu: destek kişisini listeden çıkarır, **kullanıcının arşivindeki** destek konuşmasını siler ve `GET /chat/conversations/cleared`
listesine `{ type: "direct", id: "0", jid: "t{tenant}u0@…", clearedAt }` ekler (kullanıcının kendi "konuşmayı sil"iyle aynı kayıt). Ardından kullanıcıya
**gövdesiz** bir mesaj gelir (push üretmez; çevrimdışıysa bağlanınca gelir):

```xml
<message type="chat" from="t{tenant}u0@…" to="…">
  <support-closed xmlns="urn:repzone:chat:support" ticket="{guid}" rating="true" at="2026-12-09T11:10:31Z"/>
</message>
```

Mobil şunu yapar:

1. Destek konuşmasını **yerel veritabanından siler** (mesajlar, ekler, konuşma satırı) ve listeden kaldırır. Bu mesaj sohbete yazılmaz, bildirim göstermez.
   Sinyal kaçsa da `cleared` listesindeki `clearedAt` öncesi her şeyi silmek yeterlidir (diğer cihazlar ve yeniden kurulum).
2. `rating="true"` ise **memnuniyet anketini** gösterir: 1-5 yıldız, "Sorununuz çözüldü mü?" Evet / Hayır, isteğe bağlı yorum (en fazla 500 karakter).
   Uygulama o an açık değilse ya da sinyal kaçtıysa: uygulama açılışında / sohbet ekranına girişte `GET /chat/support/rating` sorulur.

| Uç | Gövde | Cevap |
|---|---|---|
| `GET /chat/support/rating` | — | `200 { ticketId, supportName, closedAt }` ya da `204` (sorulacak anket yok) |
| `POST /chat/support/rating` | `{ ticketId, stars: 1-5, resolved: true\|false, comment? }` | `200 { ok: true }` |
| `POST /chat/support/rating` (atla) | `{ ticketId, skip: true }` | `200` — bir daha sorulmaz |

Hatalar: `400 invalid_stars` / `invalid_resolved` / `comment_too_long`, `404 ticket_not_found`, `409 already_answered` (başka cihazdan cevaplanmış: kartı kapatın).
Yalnız **en son** kapanan konuşma sorulur ve 7 günden eski kapanış sorulmaz; kullanıcı kartı kapatırsa (geri / dışarı dokunma) `skip: true` gönderin ki tekrar çıkmasın.

### Kişiler

`GET /chat/contacts` (isteğe bağlı `?refresh=true`: Repzone'dan zorla yenile)

```json
[{ "userId": 201, "representativeId": 4512, "jid": "t7u201@localhost", "displayName": "Mehmet Temsilci", "role": "Representative", "photoPath": null }]
```

Kişiler Repzone'daki ekip bilgisinden otomatik üretilir. Mobil ayrıca bir şey yapmaz.

`representativeId` sesli arama gibi ana Repzone sunucusuna giden işlemler içindir; Chat API kendisi kullanmaz.

- Kaynak: kişinin kendi token'ındaki `RepresentativeId` claim'i (her Chat API isteğinde güncellenir) ve `Auth/Info/ChatMember` yanıtındaki `RepresentativeId` alanı. `0` veya eksik değer "bilinmiyor" sayılır ve bilinen değeri silmez.
- `null` olduğu durumlar: kişinin temsilci kaydı yoksa (iki kaynakta da `0`/yok); Team yanıtında alan gelmiyor ve kişi sohbete hiç girmemişse; alan eklenmeden önce oluşmuş kayıtlarda, kişi yeniden istek atana veya onu ekibinde gören biri rehberini yenileyene kadar. `null` ise arama düğmesini göstermeyin.
- Ters yönlü kişi (temsilcinin gördüğü amir): değer amirin kendi token'ından gelir.
- Değer sonradan dolabilir; kişi listesini yenilediğinizde güncelleyin.

### Gruplar

| İstek | Anlamı |
|---|---|
| `GET /chat/groups` | `[{ id, name, roomJid, ownerUserId, isOwner, memberCount, photoPath }]` |
| `POST /chat/groups` `{ name, memberUserIds }` | Grup oluşturur (201). Üyeler yalnızca kişi listesinden seçilebilir |
| `GET /chat/groups/{id}` | `{ id, name, roomJid, ownerUserId, isOwner, members: [{ userId, jid, displayName, isOwner }], photoPath }` |
| `POST /chat/groups/{id}/members` `{ userIds }` | Üye ekler (yalnızca sahip) |
| `DELETE /chat/groups/{id}/members/{userId}` | Üyeyi çıkarır (sahip) veya kendini çıkarır (`userId` = kendi kimliği). Sahip ayrılamaz (409) |
| `DELETE /chat/groups/{id}` | Grubu siler (yalnızca sahip) |
| `PUT /chat/groups/{id}/photo` `{ path }` | Grup fotoğrafını ayarlar veya değiştirir (yalnızca sahip), 204 |
| `DELETE /chat/groups/{id}/photo` | Fotoğrafı kaldırır (yalnızca sahip), 204 |

**Grup fotoğrafı:** istemci resmi sıkıştırıp görsel container'ına yükler, sonra `PUT` çağırır; `POST /chat/attachments` **çağırmaz** (fotoğraf sohbet eki değildir, "sohbeti sil" ve saklama süresi silmez). Yol kuralı ek kaydındakiyle aynıdır, yalnız resim uzantıları (400 `invalid_path`). Fotoğraf değişince, kaldırılınca veya grup silinince eski dosya orijinali ve kopyalarıyla depodan silinir (silme moduna göre); aynı dosya hâlâ kayıtlı bir ek ya da başka bir grubun fotoğrafıysa durur. Her yüklemede yeni dosya adı kullanın. Başarılı `PUT`/`DELETE` sonrası diğer üyelerin her birine `group-added` sinyali yollayın (bölüm 5). Kopyalar birkaç dakika sonra oluştuğu için o ana kadar `image-raw/{yol}` gösterin.

### Konuşmayı silme (yalnız silende)

| İstek | Anlamı |
|---|---|
| `DELETE /chat/conversations/direct/{userId}` | Birebir konuşmayı yalnız çağırandan siler. 200: `{ conversationType: "direct", conversationId, jid, clearedAt }` |
| `DELETE /chat/conversations/group/{groupId}` | Grup konuşmasını yalnız çağırandan siler (üyelik değişmez). Çıkarılmış üye ve silinmiş grup için de çalışır; kiracıda böyle grup yoksa 404 |
| `DELETE /chat/conversations/room/{roomName}` | Aynısı, yalnız oda adı biliniyorsa. `roomName` = oda JID'inin `@` öncesi (`g…`). Yanıtta `conversationId` = grup kimliği |
| `GET /chat/conversations/cleared` | Çağıranın sildiği konuşmalar, aynı alanlarla; silinmiş ve artık üye olunmayan gruplar da döner |

İstemci kuralları:

- `GET /chat/conversations/cleared` yanıtını **XMPP'ye bağlanmadan önce** alın; `jid` → `clearedAt` (UTC) olarak saklayın. Başka cihazda yapılan silme de buradan öğrenilir.
- O konuşmanın yerel deposunda `clearedAt` ve öncesi ne varsa silin.
- Sunucu zaman damgası taşıyan (arşiv veya `<delay>`) ve `clearedAt`'ten eski olan her mesajı atın: silmeden önce çevrimdışı kuyruğa düşen mesaj bağlanınca yine gelir (ölçüldü). Damgasız canlı mesajı atmayın.
- Birebir konuşmada sunucu çağıranın arşivini temizler; karşı tarafınki durur.
- **Grupta oda arşivi ortaktır, silinmez** ve "son yazışmalar" sorgusu grup mesajlarını oradan üretir: silinen grup konuşmasının eski mesajları sunucudan gelmeye devam eder. `clearedAt`'ten eski damgalı mesajları atmak bu yüzden **zorunludur**; oda geçmişini sorgularken MAM `start` alanına `clearedAt` verin.
- Eski (çıkarılmış ya da silinmiş) grubu silerken de bu istek gönderilir (silme tarihi diğer cihazlara böyle taşınır). Diğer üyelerin görünümü değişmez. Çıkaranla birebir arşivdeki `group-removed` sinyali silinmez: `clearedAt`'ten eskiyse yok sayın.
- Silme geri alınamaz. Ek dosyaları tek taraf silince durur; birebirde **iki taraf da** silince depodan silinir (bkz. Ekler). Grup sohbetini silmek dosya silmez.

### Ekler

Dosya mevcut CDN/depolamaya yüklenir, mesajda yalnızca göreli yol taşınır. Mesaj başına **tek dosya**:

```xml
<body>açıklama veya yedek metin</body>
<x xmlns="jabber:x:oob"><url>250/OperationalData/Chat/{guid}.jpg</url></x>
<media xmlns="urn:repzone:chat:0" kind="image|video|audio|document" path="250/OperationalData/Chat/{guid}.ext"
       name="teklif.pdf" mime="application/pdf" size="12345" duration="12" thumb="250/OperationalData/Chat/{guid}_thumb.jpg" fallback="true"/>
```

- `fallback="true"`: açıklama yoktur, `body` yalnız yedek metindir ("📷", "🎬", "🎤", "📄 ad"); balonda gösterilmez. Push'ta görünebilir, dosya yolu görünmez.
- `media` olmayan, yalnız OOB'li mesajda tür uzantıdan çıkarılır.
- **Toplu gönderim (albüm):** her dosya yine ayrı mesajdır; aynı seçimden gelenler `media` öğesinde ortak `album="<uuid>"` taşır (tek dosyada ve iletilen mesajda boş). Aynı göndericiden art arda gelen, `album` değeri aynı resim/video mesajları tek ızgara balonda gösterilir; araya başka mesaj, geri alınan mesaj veya gün değişimi girerse grup bölünür. **Tepki albüm balonuna aittir:** gösterimde gruptaki mesajların tepkileri kişi başına birleştirilir (aynı kişide albümde önce gelen kazanır); tepki verirken ilk mesaja yazılır, kişinin diğer mesajlardaki tepkileri boş `reactions` ile temizlenir; birleşik tepkisiyle aynı emojiye basmak hepsini kaldırır. Yanıt, iletme ve geri alma kare başınadır.
- Resim ve video küçük resmi görsel CDN'inden (`images/xs/{yol}` küçük, `images/xl/{yol}` tam); video, ses ve belge dosya deposundan okunur. Resmin yüklenen orijinali `image-raw/{yol}` içindedir; kopyalar yüklemeden birkaç dakika sonra oluşur, o ana kadar orijinali gösterin. Depodan silme orijinali ve tüm kopyaları (`xs s m l xl`) kapsar.
- Sınırlar (istemcide): video 60 sn / 25 MB, belge 20 MB, ses 5 dk, resim en fazla 1920 px.

**Kayıt (zorunlu):** yüklenen her dosya (küçük resim ayrıca) kaydedilir; iletilen ek hedef konuşma için de kaydedilir.

`POST /chat/attachments` `{ "path": "250/OperationalData/Chat/{guid}.jpg", "conversationType": "direct" | "group", "conversationId": "<karşı userId | grup id>", "sizeBytes": 12345 }` → 201 `{ "id": "..." }`

- Yol yalnız `{kendi tenantId}/OperationalData/Chat/{ad}.{uzantı}` olabilir (`ad`: 8-100 harf, rakam, `-`, `_`; uzantı: jpg jpeg png gif webp heic mp4 mov 3gp m4a aac mp3 ogg pdf doc docx xls xlsx csv). Aksi halde 400 `invalid_path`.
- Dosya şu durumlarda depodan silinir: birebir konuşmayı **iki taraf da** sildiyse (silmelerden önce kaydedilmiş ekler) veya tenant saklama süresi dolduysa. Aynı yol başka bir konuşmada hâlâ kayıtlıysa dosya durur. Kaydedilmeyen dosya hiç silinmez.
- Silinmiş dosyaya ait balonda "dosya artık yok" gösterin. CDN önbelleği bir süre eski kopyayı sunabilir.

### Cihaz (push)

| İstek | Anlamı |
|---|---|
| `POST /chat/devices` `{ platform: "android" \| "ios", fcmToken }` | 201 veya 200: `{ id, pushJid, node, secret }` |
| `GET /chat/devices` | Kullanıcının cihazları |
| `DELETE /chat/devices/{id}` | Cihaz kaydını siler (çıkışta çağırın) |

### Hata kodları

| HTTP | `error` | Anlamı |
|---|---|---|
| 401 | (yok) | Repzone token geçersiz veya süresi dolmuş: Repzone oturumunu yenileyin |
| 403 | `chat_not_enabled` | Kullanıcı engelli veya tenant sohbete kapalı |
| 403 | `groups_disabled`, `attachments_disabled` | Tenant ayarı kapalı (bkz. Tenant ayarları) |
| 400 | `attachment_too_large` | Ek, tenant'ın `maxAttachmentMb` sınırını aşıyor |
| 403 | `member_not_allowed`, `owner_only`, `not_a_member`, `contact_not_allowed` | Yetki |
| 400 | `invalid_name`, `no_members`, `too_many_members`, `invalid_platform`, `invalid_token`, `too_many_devices`, `invalid_path` … | Doğrulama |
| 409 | `owner_cannot_leave` | Sahip gruptan ayrılamaz |
| 429 | (yok) | Hız sınırı: biraz bekleyip tekrar deneyin |
| 502 | `chat_server_unavailable` | XMPP sunucusuna ulaşılamıyor |

### Sınırlar

Mesaj en fazla **2000 karakter** (mobil ve sunucu tarafında sınırlayın), mesaj başına **tek ek**, grup adı 100 karakter, grup üye sınırı `Chat:MaxGroupMembers` (varsayılan 200; kiracı ayarıyla en çok `Chat:MaxGroupMembersCeiling` = 200'e kadar değiştirilebilir), kullanıcı başına 10 cihaz.

## 3. XMPP bağlantısı

1. `POST /chat/session` alın.
2. Bağlanın: **host** = `xmppHost` (boşsa Chat API'nin adresi), **port** = `xmppPort`, **XMPP alan adı** = `domain`. SASL **PLAIN**: kullanıcı adı = `jid`'in `@` öncesi kısmı (`t7u101`), parola = `session.token`.
3. Geliştirmede TLS yoktur: Smack'te `SecurityMode.disabled`. **Üretimde STARTTLS zorunludur** ve sertifika doğrulanmalıdır.
4. Stream Management'ı (resumption) açın ve `<presence/>` gönderin.
5. Bağlantı kurulduktan sonra **yaklaşık 1 saniye bekleyip** diğer IQ'ları (örn. push `enable`) gönderin. Stream Management açılırken aynı anda giden IQ'ların yanıtı kaybolabilir (ölçüldü).
6. Bağlantı koparsa üstel beklemeyle yeniden bağlanın ve her seferinde **yeni** `POST /chat/session` alın.

Smack örnek iskelet:

```kotlin
val config = XMPPTCPConnectionConfiguration.builder()
    .setHost(session.xmppHost ?: chatApiHost)
    .setPort(session.xmppPort)
    .setXmppDomain(session.domain)
    .setUsernameAndPassword(session.jid.substringBefore('@'), session.token)
    .setSecurityMode(ConnectionConfiguration.SecurityMode.disabled) // yalnızca geliştirme
    .build()
```

## 4. 1:1 sohbet

- Gönder: `<message type="chat" to="t7u201@localhost" id="<uuid>"><body>metin</body></message>`.
- Al: `type="chat"` mesajı. Yinelenenleri `id` (ve varsa `urn:xmpp:sid:0` `stanza-id`) ile ayıklayın.
- Yerel yankı gösterirseniz mesajın `id`'sini saklayın: geçmiş sorgusunda aynı `id` ile gelir.

### Geçmiş (MAM, XEP-0313)

Karşı kişiyle son 50 mesaj:

```xml
<iq type="set" id="q1">
  <query xmlns="urn:xmpp:mam:2" queryid="q1">
    <x xmlns="jabber:x:data" type="submit">
      <field var="FORM_TYPE" type="hidden"><value>urn:xmpp:mam:2</value></field>
      <field var="with"><value>t7u201@localhost</value></field>
    </x>
    <set xmlns="http://jabber.org/protocol/rsm"><max>50</max><before/></set>
  </query>
</iq>
```

Sonuçlar `<message><result queryid="q1" id="..."><forwarded><delay stamp="..."/><message .../></forwarded></result></message>` olarak gelir, ardından IQ sonucu. Daha eskiler için `<before>İLK-SONUÇ-ID</before>`.

`with` alanı verilmezse sonuç tüm yazışmalardır; kişi listesinde "son yazışmalar" sıralaması bununla kurulabilir.

### Teslim ve okundu bilgisi (XEP-0184 / XEP-0333, 1:1; grup için bölüm 5)

- **Giden mesaja** ekleyin: `<request xmlns="urn:xmpp:receipts"/>` ve `<markable xmlns="urn:xmpp:chat-markers:0"/>`.
- **Teslim** (mesaj cihaza ulaşınca, `request` varsa):

  ```xml
  <message type="chat" to="t7u101@localhost" id="<yeni-uuid>">
    <received xmlns="urn:xmpp:receipts" id="MESAJ-ID"/>
    <store xmlns="urn:xmpp:hints"/>
  </message>
  ```

- **Okundu** (kullanıcı sohbeti görünce, `markable` varsa): aynı biçimde `<displayed xmlns="urn:xmpp:chat-markers:0" id="MESAJ-ID"/>`. O mesaja kadarki tüm giden mesajlar okunmuş sayılır; en sonuncusu için bir tane yeter.
- Bu bildirimler **arşive yazılır**: geçmiş yüklerken durumu onlardan yeniden kurun. Kendi gönderdiğiniz `displayed` de arşivdedir; aynısını tekrar göndermeyin. Gövdesizdirler, mesaj balonu üretmeyin.
- Bildirimler MAM sayfasında yer tutar (50 sonucun bir kısmı mesaj olmayabilir); sayfalamayı buna göre yapın.
- Çevrimdışı alıcıya giden bildirimler **push üretmez** (`mod_push` `notify_on: messages`).

### Durum (presence)

- Chat API, kişi kurallarından XMPP roster'ını kendisi kurar (`POST /chat/session` ve `GET /chat/contacts` sırasında). İstemcinin roster eklemesi veya abonelik istemesi gerekmez. İki yönlü kural `both`, tek yönlü kural `to`/`from` olur.
- Bağlanınca `<presence/>` gönderin; başka durum için `<presence><show>away|dnd</show><status>metin</status></presence>`.
- Dinleyin: `from` = `bare/resource`. Aynı kişinin birden fazla cihazı olabilir, resource başına tutup birleştirin. `type="unavailable"` o resource'u kaldırır.
- Kişi listesindeki birinden `type="subscribe"` gelirse `subscribed` dönün (normalde gelmez).
- Bağlantı habersiz koparsa akış yönetimi oturumu bir süre (varsayılan 300 sn) canlı tutar; bu sürede kişi çevrimiçi görünebilir. Uygulamadan çıkarken `<presence type="unavailable"/>` gönderip akışı düzgün kapatın.

### Mesajı geri alma (XEP-0424, yalnız 1:1)

```xml
<message type="chat" to="t7u201@localhost" id="<yeni-uuid>">
  <retract xmlns="urn:xmpp:message-retract:1" id="GERİ-ALINAN-MESAJ-ID"/>
  <store xmlns="urn:xmpp:hints"/>
</message>
```

- Gövde yoktur; push üretmez, çevrimdışı alıcıya bağlanınca teslim edilir.
- Gönderen yalnız kendi mesajını ve karşı taraf `displayed` göndermemişken geri alır. **Bu kural yalnız istemcidedir, sunucu zorlamaz.**
- Alıcı, geri almayı yalnız asıl mesajın göndericisinden geliyorsa uygular ve "Bu mesaj geri alındı" gösterir.
- **Sunucu asıl mesajı iki tarafın arşivinden de siler** (ölçüldü). Geçmiş sorgusunda yalnız geri alma kaydı gelir: asıl mesaj bulunamasa da bu kayıttan "geri alındı" balonu üretin ve yerel depodaki metni silin.
- **Yalnız yazar geri alabilir (sunucu zorlar).** Başkasının mesajını hedefleyen geri alma iletilmez ve arşive dokunmaz; gönderene `type="error"` (`not-allowed`) döner. Bunu hata olarak işleyin, mesajı yerelde silmeyin. Denetim `ejabberd/modules/mod_retract_guard.erl` içindedir (ejabberd'nin kendisi göndereni doğrulamaz). Karşı tarafa daha önce **aynı kimlikle** mesaj göndermiş biri o kimliğin geri alınmasını engelleyebilir; mesaj kimliklerini rastgele UUID üretin.

### Yazıyor bilgisi (XEP-0085, 1:1; grup için bölüm 5)

```xml
<message type="chat" to="t7u201@localhost" id="<uuid>">
  <composing xmlns="http://jabber.org/protocol/chatstates"/>
  <no-store xmlns="urn:xmpp:hints"/>
</message>
```

- Yazmaya başlayınca `composing`, duraklayınca (konsolda 5 sn) veya metin silinince `<paused/>` (aynı biçimde) gönderin.
- Gövdeli mesaja `<active xmlns="http://jabber.org/protocol/chatstates"/>` ekleyin; ayrıca `paused` gerekmez.
- Gösterge şu durumlarda kalkar: `paused`, `active`, `inactive`, `gone`, o kişiden mesaj gelmesi, kişinin `unavailable` olması. `paused` kaybolabileceği için alıcı bir zaman aşımı da koymalı (konsolda 60 sn); uzun yazarken `composing`'i yaklaşık 20 sn'de bir yineleyin.
- `no-store` sayesinde arşive yazılmaz ve sonradan teslim edilmez.

### Tepki, yanıt ve iletme (1:1 ve grup)

Tepki (XEP-0444); grupta `type="groupchat"` ve `to` = oda JID:

```xml
<message type="chat" to="t7u201@localhost" id="<uuid>">
  <reactions xmlns="urn:xmpp:reactions:0" id="HEDEF-MESAJ-ID"><reaction>👍</reaction></reactions>
  <store xmlns="urn:xmpp:hints"/>
</message>
```

- Her gönderim o kişinin o mesajdaki tepkilerinin **tamamıdır**; `reaction` öğesi yoksa tepki kaldırılmıştır. Kişi + mesaj başına en yeni zamanlı olanı tutun.
- Gövde yoktur: push üretmez; `store` ipucu olmazsa oda arşivine yazılmaz.
- Yanıt (XEP-0461): gövdeli mesaja `<reply xmlns="urn:xmpp:reply:0" id="HEDEF" to="yazarJid"/>` (grupta `oda/nick`). Hedef yerelde yoksa yedek bir metin gösterin.
- İletilmiş mesaj: `<forward-mark xmlns="urn:repzone:chat:0"/>`.

## 5. Grup sohbeti: odaya KATILMAYIN

**Kural: istemci MUC odasına hiç katılmaz (presence göndermez).** Üyelikte API sizin yerinize aboneliği yönetir. Nedeni ölçüldü: odaya katılan bir istemcinin bağlantısı sert kopunca (uygulama öldürülürse, ağ düşerse) oda onu yaklaşık 300 saniye "katılımcı" sayar ve aynı kullanıcının yeni oturumuna oda mesajı vermez. Katılmadan hem alma hem gönderme çalışır.

- **Al:** mesaj kullanıcının bare JID'ine bir `pubsub#event` zarfıyla gelir:

  ```xml
  <message to="t7u201@localhost" from="g…@conference.localhost">
    <stanza-id by="t7u201@localhost" id="…" xmlns="urn:xmpp:sid:0"/>
    <event xmlns="http://jabber.org/protocol/pubsub#event">
      <items node="urn:xmpp:mucsub:nodes:messages">
        <item id="…"><message from="g…@conference.localhost/t7u101" type="groupchat" id="…"><body>metin</body></message></item>
      </items>
    </event>
  </message>
  ```

  İç `message` açılır. `from`'un kaynak kısmı (`t7u101`) göndericinin JID yerel kısmıdır, görünen adı `GET /chat/groups/{id}` üye listesinden çözün.
- **Gönder:** `<message type="groupchat" to="g…@conference.localhost" id="<uuid>"><body>…</body></message>`. Gönderen kendi mesajını da zarfla geri alır; `id` ile yinelenenleri ayıklayın.
- **Geçmiş:** MAM sorgusu `to="g…@conference.localhost"` ile, `with` alanı olmadan.
- Grup mesajları kullanıcının kendi arşivine **yazılmaz** (`mod_mam: user_mucsub_from_muc_archive`); tek kayıt **oda arşividir**. `with` alanı olmadan yapılan "son yazışmalar" sorgusunda sunucu, abone olunan grupların mesajlarını oda arşivinden aynı zarf biçiminde ekler: grup listesindeki son mesajı ve sırayı buradan kurun. Gruptan çıkarılan veya grubu silinen kullanıcı o grubun mesajlarını sunucudan **artık alamaz** (yerel kopyası durur, yeni kurulumda gelmez). Sonradan eklenen üye önceki mesajları bu sorguda da görür.
- **Çevrimdışıyken gelen zarf:** gönderim zamanı iç `message`'da değil, **dış** zarftaki `<delay xmlns="urn:xmpp:delay">` içindedir. Okunmazsa mesaj bağlanma saatiyle görünür.
- **Üyelik değişikliği bildirilmez:** gruba eklenen, çıkarılan veya grubu silinen kullanıcıya sunucudan XMPP haberi gelmez. Grup listesini sohbet ekranı açılırken yenileyin; listede olmayan odadan canlı mesaj gelince de yenileyin. Üye olmayanın gönderdiği mesaj `type="error"` ile döner: kullanıcıya gösterin ve listeyi yenileyin.
- **Ekleme sinyali (istemci gönderir):** üyeyi ekleyen istemci, `POST /chat/groups` (her üyeye) ve `POST /chat/groups/{id}/members` (eklenenlere) başarılı olduktan sonra eklenenin bare JID'ine (grup detayından) gövdesiz, arşivlenmeyen mesaj yollar; kendisine göndermez.
  `<message type="chat" id="<uuid>" to="t250u101@…"><group-added xmlns="urn:repzone:chat:0" room="g…@conference.…"/><no-store xmlns="urn:xmpp:hints"/></message>`
  Alıcı: yalnız `type="chat"` canlı mesaj; tek yaptığı `GET /chat/groups` ile listeyi yenilemek (satır, balon, bildirim yok). Gönderene güvenilmez, doğrulama liste sorgusudur; art arda gelenleri birleştirin. Ölçüldü (`poc/group-added-probe.mjs`): çevrimiçi alıcıya bir kez ve `<delay>`'siz ulaşır; push üretmez; çevrimdışı kuyruğa ve iki tarafın arşivine yazılmaz, yani çevrimdışı alıcı sinyali hiç almaz (bağlanınca liste zaten yenilenir).
- **Çıkarma sinyali (istemci gönderir):** üyeyi çıkaran istemci, `DELETE …/members/{userId}` başarılı olduktan sonra (`userId` kendisi değilse) çıkarılanın bare JID'ine gövdesiz mesaj yollar; kendi ayrılmasında ve grup silmede gönderilmez.
  `<message type="chat" id="<uuid>" to="t250u101@…"><group-removed xmlns="urn:repzone:chat:0" room="g…@conference.…" name="Grup adı" by="Çıkaranın adı"/><store xmlns="urn:xmpp:hints"/></message>`
  Alıcı: yalnız `type="chat"`, kendi gönderdiğini yok sayar, `id` ile yineleneni ayıklar, grubun sahibini biliyorsa gönderen o değilse yok sayar; üyeliği ayrıca `GET /chat/groups` ile doğrular. Sinyali herhangi bir kullanıcı gönderebilir, tek başına kanıt saymayın. Ölçüldü (`poc/group-removed-probe.mjs`): push üretmez; çevrimdışı alıcı bağlanınca `<delay>` ile alır; iki tarafın arşivine de yazılır.
- Çıkarılmış üyenin adı `GET /chat/groups/{id}` listesinde yoktur; eski mesajları için yedek bir etiket gösterin. Yeniden veya sonradan eklenen üye, oda geçmişinin tamamını görür.

### Grupta teslim ve okundu (XEP-0184 / XEP-0333)

- Giden grup mesajına `<markable xmlns="urn:xmpp:chat-markers:0"/>` ekleyin; yalnız `markable` mesajlara karşılık verin.
- Teslim: `<message type="groupchat" to="ODA" id="<uuid>"><received xmlns="urn:xmpp:receipts" id="MESAJ-ID"/><store xmlns="urn:xmpp:hints"/></message>`
- Okundu: aynı biçimde `<displayed xmlns="urn:xmpp:chat-markers:0" id="MESAJ-ID"/>`.
- Kimin gönderdiği iç `message`'ın `from` kaynağıdır (`oda/nick`). Gönderen kendi işaretini de geri alır: kendi `displayed` kaydınızı "buraya kadar okudum" bilgisi olarak kullanın, sayaçlara katmayın.
- `displayed` (ve konsolda `received`) o mesaja **kadar** olan mesajları kapsar. "Okundu n/m" için m = üye sayısı − 1.
- Ölçüldü (`poc/group-signals-probe.mjs`, 18/18): odaya katılmadan gönderilen gövdesiz `reactions`, `received`, `displayed` tüm abonelere iletilir, `store` ile oda arşivinde saklanır, çevrimdışı aboneye bağlanınca teslim edilir ve push üretmez.
- Bu işaretler arşiv sayfasında yer tutar: grup geçmişinde sayfa boyutunu geniş tutun veya mesaj sayısı yetene kadar geriye sayfalayın.

### Grupta yazıyor bilgisi (XEP-0085)

`<message type="groupchat" to="ODA"><composing xmlns="http://jabber.org/protocol/chatstates"/><no-store xmlns="urn:xmpp:hints"/></message>` (boşta kalınca `<paused/>`).

- Gönderim: yazarken en sık 5 sn'de bir `composing`, 4 sn boşta kalınca `paused`; mesaj gönderince ayrıca bir şey yollamayın.
- Alım: `pubsub#event` zarfıyla gelir; kim olduğu iç `message`'ın `from` kaynağıdır (`oda/nick`). Kendi sinyalinizi yok sayın; `paused` gelince, o kişiden mesaj gelince veya zaman aşımında (konsolda 12 sn) göstergeyi kaldırın; `<delay>` taşıyanı dikkate almayın.
- Ölçüldü (`poc/group-live-probe.mjs`): odaya katılmadan gönderilen sinyal tüm abonelere birer kez ulaşır (gönderen yankı alır); push üretmez; çevrimdışı kuyruğa, oda ve abone arşivine yazılmaz.

### Grup anketi (`urn:repzone:chat:0`)

Yalnız grupta; "yalnız sahip açar ve kapatır" istemci kuralıdır, sunucu denetlemez.

```xml
<message type="groupchat" to="ODA" id="<uuid>">
  <body>📊 Soru
- Seçenek 1
- Seçenek 2</body>
  <poll xmlns="urn:repzone:chat:0" multiple="false">
    <question>Soru</question>
    <option id="1">Seçenek 1</option>
    <option id="2">Seçenek 2</option>
  </poll>
  <markable xmlns="urn:xmpp:chat-markers:0"/>
</message>
```

- Soru 1-250 karakter, 2-10 seçenek, her biri 1-100 karakter. `body` eski istemci ve push için yedek metindir; `poll` varsa ayrıca gösterilmez. Yanıt eklenebilir, iletme kapalıdır.
- Oy (gövdesiz): `<message type="groupchat" to="ODA" id="<uuid>"><poll-vote xmlns="urn:repzone:chat:0" poll="ANKET-MESAJ-ID"><choice id="2"/></poll-vote><store xmlns="urn:xmpp:hints"/></message>`. Her gönderim kişinin o anketteki seçimlerinin tamamıdır (`choice` yoksa oy geri alınmış); kişi başına en yeni zamanlı olan geçerlidir; tek seçimlide ilk `choice`; bilinmeyen kimlik yok sayılır.
- Kapatma (gövdesiz): aynı biçimde `<poll-close xmlns="urn:repzone:chat:0" poll="ANKET-MESAJ-ID"/>`. Yalnız anketi gönderenden gelirse geçerlidir; kapanıştan sonraki zamanlı oylar sayılmaz (kişinin kapanıştan önceki son oyu kalır). Yeniden açma yoktur.
- Zaman: arşiv veya `<delay>` damgası; damgasız canlı sinyalde alınış anı.
- Ölçüldü (`poc/group-live-probe.mjs`, 22/22): oy ve kapatma tüm abonelere ulaşır, oda arşivinde saklanır, çevrimdışı aboneye bağlanınca teslim edilir, push üretmez; anket mesajı (gövdeli) push üretir.
- Oy ve kapatma da arşiv sayfasında yer tutar: anket sonucu için o anketten sonrasını eksiksiz okuyun.
- Test konsolu dosya yükleyemez: grup fotoğrafını yazışmalardaki bir resimden seçer veya CDN yolu elle yazılır.

## 6. Push bildirimi (FCM)

1. Mevcut `RepzoneFirebaseMessagingService.onNewToken` zaten FCM token'ını alıyor. Aynı token'ı `POST /chat/devices` ile kaydedin → `{ id, pushJid, node, secret }`.
2. Her XMPP bağlantısında (bağlandıktan ~1 sn sonra) XEP-0357 `enable` gönderin:

   ```xml
   <iq type="set" id="p1">
     <enable xmlns="urn:xmpp:push:0" jid="PUSHJID" node="NODE">
       <x xmlns="jabber:x:data" type="submit">
         <field var="FORM_TYPE"><value>http://jabber.org/protocol/pubsub#publish-options</value></field>
         <field var="secret"><value>SECRET</value></field>
       </x>
     </enable>
   </iq>
   ```

   Smack: `PushNotificationsManager.enable(pushJid, node, mapOf("secret" to secret))`.
3. Çıkışta `DELETE /chat/devices/{id}` ve XEP-0357 `disable`.
4. Bildirim yalnızca kullanıcı **çevrimdışı veya pasifken** gelir. İçeriği: FCM `notification` (başlık = gönderen adı veya grup adı, gövde = "Yeni mesaj") ve `data`:

   | `data` alanı | Değer |
   |---|---|
   | `type` | `chat` veya `groupchat` |
   | `sender` | Gönderen JID (grupta oda JID'i, gönderen adı yok) |
   | `count` | Mesaj sayısı |
   | `groupId` | Yalnızca grupta |

5. `RepzoneFirebaseMessagingService.onMessageReceived` → `NotificationMessageHandler`: `data.type` `chat` veya `groupchat` ise sohbet ekranına yönlendirin. Uygulama arka plandayken FCM `notification` bloğunu sistem tepsisinde kendisi gösterir, dokununca `data` ile açın.
6. Mesaj metni push yükünde **yoktur** (gizlilik); açılınca XMPP'den alınır.

## 7. Uygulama yaşam döngüsü

- Ön planda bağlantıyı açık tutun. Arka planda bağlantıyı bırakmak serbesttir: push devreye girer. Android'de ön plan servisi kullanılırsa pil etkisini düşünün.
- Repzone token'ı yenilendiğinde ve XMPP yeniden bağlanırken yeni `POST /chat/session` alın.
- `401` → Repzone oturumunu yenileyin. `403 chat_not_enabled` → sohbet kapalı, kullanıcıya bildirin.
- Çıkış (logout): cihaz kaydını silin, XMPP bağlantısını kapatın, yerel sohbet önbelleğini temizleyin.

## 8. Yerel test

- Tablet ve PC aynı ağda. `.env`: `CHAT_API_BIND=0.0.0.0`, `CHAT_PUBLIC_HOST=<PC IP>`. Windows güvenlik duvarında 5290 ve 5222 açık. Uygulama ayarına `http://<PC IP>:5290` girin.
- Android debug sürümünde HTTP için `android:usesCleartextTraffic="true"` (veya ağ güvenlik yapılandırması) gerekir.
- Test konsolu (`http://localhost:5290/console/`) ile PC'den başka kullanıcı olarak yazışıp tablette görebilirsiniz.
- Gerçek Repzone API'siyle: `.env` içine o API'nin adresi (`REPZONE_API_BASE_URL`, konteynerden erişilebilir), imza anahtarı (`DEV_REPZONE_SIGNING_KEY` = o ortamın `JWTSecret`'i) ve issuer/audience değerleri yazılır.

## 9. Açık konular

- **Temsilci → amir kişisi:** kişi kaynağı Repzone `Auth/Info/ChatMember` ucudur. Temsilciler için bu uç boş dönerse, temsilci amirini ancak amir sohbete en az bir kez girdiğinde görür. Gerekirse ek bir kaynak (örn. token'daki `OwnerUserId`) eklenebilir.
- **İptal edilmiş token'lar:** Repzone şifre değişiminde eski token'ları düşürür, Chat API yalnızca imza ve süreye bakar. Token süresi dolana kadar (30 gün) geçerli kalır. Üretimde Repzone'a geçerlilik sorusu eklenebilir.
- **Gönderen adı (grup push):** ejabberd bildirimde yalnızca oda JID'ini iletir, başlıkta grup adı vardır.
- **Görsel mesaj biçimi:** XEP-0066 önerilir, henüz sunucuda zorlanmıyor.

## Canlı izleme (deneme, PubSub)

Sunucuda `Live:Enabled=true` ve ejabberd'de `mod_pubsub` açıkken çalışır; kapalıyken `/chat/live/*` 404 döner. Veri arşivlenmez, çevrimdışı kuyruğa ve bildirime girmez; kanal yalnız temsilcinin son durumunu tutar.

**Temsilci (yayınlayan):** XMPP bağlantısından önceki `/chat/session` çağrısı gerekir. `POST /chat/live/publisher` → `{ service, node, itemId }`. Her gönderimde:

```xml
<iq type='set' to='{service}'>
  <pubsub xmlns='http://jabber.org/protocol/pubsub'>
    <publish node='{node}'>
      <item id='{itemId}'><data xmlns='urn:repzone:live:0'>{JSON}</data></item>
    </publish>
  </pubsub>
</iq>
```

JSON tek parça güncel durumdur (her yayın öncekinin yerine geçer):

```json
{
  "sentAt": 1767000000000,
  "location": { "latitude": 41.0, "longitude": 28.9, "accuracy": 5.0, "speed": 2.1, "heading": 90.0, "altitude": 40.0, "batteryLevel": 80, "dailyOperationType": 6, "description": "", "reverseGeocoded": "", "isMock": false, "capturedAt": 1767000000000 },
  "summary": [ { "subTypeName": "Sipariş", "processCount": 3, "totalAmount": 3750.0 } ],
  "visitProgress": { "routeCustomerCount": 24, "visitedRouteCustomerCount": 3, "offRouteVisitedCustomerCount": 0, "inProgressVisitCount": 1, "inProgressCustomerName": "Market" }
}
```

`summary` ve `visitProgress` alan adları BO'ya giden GPS paketindeki adlarla aynıdır. Çevrimdışı biriken eski noktalar kanala gönderilmez, yalnız en yeni durum gönderilir. Yayın başarısız olursa BO gönderimi etkilenmez.

**İzleyen:** `POST /chat/live/watch` → `{ service, itemId, channels: [{ userId, representativeId, displayName, node }] }`. Abonelikleri sunucu kurar; istemci yalnız bağlanıp presence gönderir. Her kanalın son durumu bağlanınca kendiliğinden, sonrakiler anında `message type='headline'` içinde `pubsub#event` olarak gelir. Yetki listesi `Live:TeamPath` (varsayılan `/api/Auth/Info/Team`) cevabıdır. Yetkisi kalkan temsilcinin aboneliği izleyicinin bir sonraki `watch` çağrısında silinir.

Deneme sayfası (yalnız `Dev:Enabled`): `/console/live.html`.
