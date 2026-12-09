# Kế hoạch quên mật khẩu và khôi phục mật khẩu

## 1. Trạng thái, phạm vi và quyết định đã chốt

**Cập nhật 08/12/2026: đã triển khai code, kiểm thử cô lập và bật Docker local theo yêu cầu người dùng.** Các mục 1–13 giữ thiết kế và tiêu chí nghiệm thu; trạng thái code/kiểm thử và hướng dẫn bật được ghi riêng ở mục 14. Người dùng đã migrate/rebuild trước khi bật; chưa triển khai production hoặc kiểm chứng email thật cho recovery.

Các lựa chọn người dùng đã chốt:

1. Dùng **mã 6 số gửi qua email**, nhập tại browser profile đang yêu cầu khôi phục; không dùng link đặt lại mật khẩu.
2. Cho nhập **email hoặc SĐT**, nhưng chỉ gửi mã đến **email hiện đang lưu của tài khoản**. Không có ô chọn email nhận khác.
3. Nếu mất email, liên hệ **SUPER_ADMIN xác minh và hỗ trợ thủ công**; chưa có luồng tự phục vụ thay email.

Kết quả mong muốn: người còn quyền truy cập email có thể đặt mật khẩu mới khi không nhớ mật khẩu cũ. Việc khôi phục không tự đăng nhập, không mở khóa tài khoản, không khôi phục browser trust và không bỏ qua OTP đăng nhập.

Không thuộc đợt này: SMS, fingerprint, giới hạn số thiết bị, passkey, CAPTCHA mới, Redis cho auth, thay đổi RBAC, mở rộng quyền ADMIN, nâng chính sách độ mạnh mật khẩu toàn hệ thống hoặc màn hình nhật ký bảo mật mới.

## 2. Nền tảng hiện có và những phần phải giữ nguyên

| Thành phần | Cách sử dụng trong đợt này |
|---|---|
| [Tra tài khoản](../../backend/src/modules/identity/auth.service.js) | Giữ quy tắc nhận diện email/SĐT; dùng chung chuẩn hóa số điện thoại. Lookup recovery phải phát hiện kết quả mơ hồ, không chọn tùy tiện `LIMIT 1` khi nhiều tài khoản khớp. Không đổi hành vi login trong lát này. |
| [Đổi mật khẩu hết hạn](../../backend/src/modules/identity/passwordChangeService.js) | Không dùng challenge hết hạn làm challenge quên mật khẩu: hai luồng có điều kiện xác thực khác nhau. |
| [Chính sách mật khẩu](../../backend/src/modules/identity/passwordPolicy.js) | Giữ chu kỳ 90 ngày và cách tính từ DB. Mật khẩu mới vẫn theo giới hạn hiện tại 6–1024 ký tự và phải khác mật khẩu cũ; kiểm tra cả FE/BE. |
| [Trigger mật khẩu 269](../../database/269-auth-password-policy.sql) | Trigger ghi `password_changed_at`; thao tác reset tăng `token_version` đúng một lần, không cộng hai lần bởi service và trigger. |
| [Schema OTP/trust 271](../../database/271-email-otp-and-browser-trust.sql) | Dùng `email_version`, trạng thái trust và sự kiện bảo mật hiện có. Không sửa migration lịch sử. |
| [Phiên MySQL](../../backend/src/modules/identity/sessionService.js) | Giữ thứ tự khóa user trước các bản ghi xác thực liên quan; reset không tạo session mới. |
| [SMTP](../../backend/src/integrations/mail/smtp.js) | Tái sử dụng Nodemailer/TLS và lỗi đã làm sạch; không tạo provider hay thư viện gửi thư khác. |
| [Bộ điều phối phiên FE](../../frontend/src/features/identity/sessionCoordinator.js) | Tái sử dụng quy tắc kiểm tra danh tính/phiên trước khi thay đổi trạng thái đăng nhập; recovery có trạng thái riêng, không giả làm OTP đăng nhập. |

### Các bất biến bắt buộc

- Mã `PASSWORD_RECOVERY` không dùng được cho `LOGIN`, đổi mật khẩu hết hạn hoặc API quản trị và ngược lại.
- Chỉ yêu cầu mã, gửi lại mã hoặc nhập sai **không** đổi mật khẩu, tăng version, thu hồi phiên đang hoạt động hoặc khóa tài khoản.
- Tài khoản không tồn tại, bị khóa, thiếu email hợp lệ hoặc lookup mơ hồ có cùng phản hồi công khai; không gửi mã cho các trường hợp này.
- Không trả email đã che, tên, role, ID tài khoản hoặc trạng thái tài khoản trước khi chứng minh quyền truy cập email. SĐT nhập vào không được dùng để khám phá email.
- Chỉ khôi phục cho tài khoản `ACTIVE`; kiểm tra lại tại lúc gửi, xác minh mã và ghi mật khẩu.
- Mã đúng vẫn cần cookie bí mật của profile yêu cầu. Nhập mã trên profile khác không đủ quyền.
- Đổi email, mật khẩu, status hoặc revoke-all trong khi đang khôi phục làm challenge cũ mất hiệu lực qua version.
- Reset thành công vô hiệu mọi phiên/JWT cũ và mọi grant tin cậy của **đúng tài khoản được reset**, không ảnh hưởng tài khoản khác.
- Sau reset phải đăng nhập lại; nếu chính sách OTP đang bật thì tiếp tục đi qua OTP đăng nhập như bình thường, kể cả profile từng được tin cậy.

## 3. Luồng giao diện

Đề xuất một trang công khai `/forgot-password` trong layout đăng nhập, có liên kết **Quên mật khẩu?** tại form login thường. Không thêm liên kết vào bước nhập OTP hoặc đổi mật khẩu hết hạn để tránh trộn các challenge.

### Bước A — Nhập thông tin

- Nhập email hoặc SĐT, nút **Gửi mã khôi phục**, liên kết quay lại đăng nhập.
- Thông báo sau khi server đã ghi nhận yêu cầu:

  > Yêu cầu đã được ghi nhận. Nếu thông tin khớp tài khoản đủ điều kiện, mã khôi phục sẽ được gửi tới email đã đăng ký. Hãy kiểm tra cả thư rác. Nếu chưa nhận được, bạn có thể gửi lại sau thời gian chờ hoặc liên hệ SUPER_ADMIN.

- Đây là xác nhận **ghi nhận yêu cầu**, không phải “đã gửi mail” hoặc “mail đã tới hộp thư”.
- Lỗi định dạng đầu vào được báo rõ nhưng không dùng lỗi này để tiết lộ sự tồn tại của tài khoản.

### Bước B — Nhập mã

- Nhập 6 chữ số, có `inputMode="numeric"` và `autoComplete="one-time-code"`.
- Hiện hạn mã, thời gian chờ gửi lại; cho phép gửi lại hoặc hủy/bắt đầu lại.
- Không hiển thị địa chỉ email lấy từ DB. Người dùng chỉ được nhắc kiểm tra email đã đăng ký.
- Khi hết lượt sai: đóng challenge hiện tại, hướng dẫn bắt đầu lại sau giới hạn áp dụng; không khóa tài khoản.
- Gửi lại không đặt lại tổng số lần sai. Sau khi gửi lại, chỉ generation mới có hiệu lực.

### Bước C — Đặt mật khẩu mới

- Chỉ hiện sau khi server xác minh mã và cấp quyền reset hạn chế.
- Hai ô mật khẩu mới/xác nhận, hỗ trợ hiện/ẩn, kiểm tra giới hạn và trùng nhau.
- Không yêu cầu mật khẩu cũ và không cho sửa email, số điện thoại, role hoặc trạng thái.
- Thông báo rõ: hoàn tất sẽ đăng xuất các phiên và xóa hiệu lực tin cậy của tài khoản này.

### Bước D — Hoàn tất

- Báo đã đổi mật khẩu, nút **Về đăng nhập**; không tự gọi login hoặc cấp token.
- Xóa mật khẩu và mã khỏi state của component.
- Nếu mạng đứt khi xác nhận: kiểm tra trạng thái challenge trước khi khuyến nghị thử lại. Không báo thất bại chắc chắn khi transaction có thể đã commit.

### F5, nhiều tab và đổi tài khoản

- Chỉ lưu metadata không bí mật như recovery ID/generation/hạn vào storage riêng; không lưu identifier, OTP, mật khẩu, cookie secret hoặc reset proof.
- F5 khôi phục bước từ server bằng metadata + cookie, không chỉ tin state đã lưu ở FE.
- Các tab cùng profile dùng Web Lock riêng cho recovery và kiểm tra expected ID/generation. Thao tác/response cũ không được cập nhật hoặc hủy luồng mới.
- Không giữ Web Lock của phiên đăng nhập trong lúc chờ gửi mail. Recovery không chạy refresh hoặc activity để gia hạn phiên.
- Nếu tab khác đăng nhập một tài khoản khác trong lúc đang khôi phục, không tự logout/xóa token hoặc refresh cookie của tài khoản đó.
- Timeout ở thao tác ghi chuyển sang trạng thái chưa rõ kết quả, không tự tạo yêu cầu mới hoặc tự phát lại reset; đối soát với server trước.

## 4. Gửi mail công khai mà không lộ tài khoản

OTP đăng nhập hiện tại được gửi sau khi đã biết mật khẩu đúng. Không sao chép nguyên cách trả lỗi gửi mail đó sang API quên mật khẩu công khai: thời gian chờ SMTP hoặc lỗi riêng cho tài khoản tồn tại có thể trở thành tín hiệu dò tài khoản.

### Phương án đề xuất để duyệt

**Ghi yêu cầu bền vững vào MySQL, trả `202`, worker gửi nền.** Dùng chính bản ghi recovery làm công việc gửi, không cần Redis, broker hay bảng nghiệp vụ khác.

1. API kiểm tra cấu hình/hạn mức, ghi challenge và trạng thái `QUEUED` trong transaction ngắn.
2. Trả cùng cấu trúc metadata/hạn/cookie cho yêu cầu hợp lệ về định dạng, kể cả trường hợp không đủ điều kiện gửi. Không đợi kết nối SMTP.
3. Worker nhận việc bằng claim/lease trong DB, sau đó khóa user → challenge để kiểm tra lại trạng thái, version, generation và thời hạn.
4. Chỉ lúc chuẩn bị gửi, worker mới sinh mã bằng CSPRNG, lưu HMAC và trạng thái `PENDING_SEND`; mã rõ chỉ tồn tại tạm trong bộ nhớ để gọi SMTP ngoài transaction.
5. Hoàn tất bằng cập nhật có điều kiện trên claim/generation/version: SMTP chấp nhận mới chuyển `READY`; lỗi chuyển `FAILED` và ghi mã lỗi đã làm sạch.
6. Challenge không đủ điều kiện gửi là bản ghi trung tính, không có quyền reset và không gửi email. API state không công bố trạng thái gửi nội bộ của cả hai loại.

**Không lưu mã rõ hoặc payload email chứa mã vào DB/queue/log.** Nếu worker chết sau khi sinh mã hoặc khi SMTP chưa rõ kết quả, lease hết hạn chuyển `SEND_UNCERTAIN`; không tự gửi lại mã cũ hay sinh mã mới âm thầm. Người dùng có thể yêu cầu gửi lại sau cooldown. Việc còn `QUEUED` chưa được nhận có thể tiếp tục sau restart.

Hạn mã tính từ lúc **yêu cầu generation đó**, không kéo dài bởi queue chậm, SMTP hoặc restart. Việc đã hết hạn không được gửi. Queue chậm/gửi thất bại phải có lỗi vận hành để xử lý; không biến thành xác nhận “đã gửi”.

### Báo lỗi và giới hạn cam kết

- DB không ghi được yêu cầu: trả lỗi `503`, không trả `202`.
- Feature/config/mail bị tắt toàn cục: thông báo tính năng chưa khả dụng cho mọi identifier; cấu hình bật nhưng không hợp lệ phải lỗi startup.
- Lỗi SMTP sau khi đã nhận yêu cầu: lưu trạng thái lỗi và sự kiện cho vận hành, log mã lỗi an toàn; không trả lỗi riêng theo tài khoản cho khách. Giao diện giữ thông báo có điều kiện ở mục 3, không tuyên bố email đã giao.
- Không cung cấp API công khai tra `SENT/FAILED`, email nhận hoặc “tài khoản tồn tại”. State chỉ trả bước nhập mã/đặt mật khẩu/hoàn tất của challenge có cookie hợp lệ.
- SMTP accept không chứng minh Inbox, Spam hoặc đã đọc. Không thêm tracking pixel.
- Không cam kết SQL/mạng chạy constant-time; loại bỏ việc chờ SMTP khỏi request và kiểm tra thực nghiệm tín hiệu thời gian rõ rệt giữa các nhóm.
- Lát đầu chưa thêm email thông báo reset thành công để không phát sinh hàng đợi gửi thư thứ hai; sự kiện reset thành công vẫn được ghi cùng transaction.

Đây là phần bổ sung kỹ thuật quan trọng của kế hoạch: cần duyệt cơ chế gửi nền và thông báo có điều kiện trước khi viết code.

## 5. Hạn mức và thời hạn đề xuất

Các giá trị dưới đây **chưa phải cấu hình đã triển khai**. Xác nhận trước khi bật local; đánh giá lại NAT/proxy trước server.

| Quy tắc | Mặc định đề xuất |
|---|---|
| Mã | 6 số, CSPRNG, tối đa 5 phút/generation tính từ yêu cầu gửi |
| Sai mã | 5 lần cộng dồn/challenge, không reset khi resend |
| Gửi lại | Cách ít nhất 60 giây giữa các yêu cầu gửi |
| Ngân sách gửi | 5 lần/giờ, 10 lần/ngày theo tài khoản; thêm bucket identifier chuẩn hóa để áp dụng cho cả tài khoản không tồn tại |
| Ngân sách sai | 20 lần/giờ/tài khoản và identifier; chỉ chặn recovery, không khóa login/tài khoản |
| IP | Request/resend gộp 20 lần/giờ/IP; verify/confirm 30 lần/5 phút/IP, cần đối chiếu IP chia sẻ |
| Tổng vòng đời | Không quá 15 phút/challenge; resend không vượt mốc này |
| Quyền đặt mật khẩu sau xác minh | Tối đa 10 phút, đồng thời không vượt mốc kết thúc challenge |
| Claim gửi | Lease có hạn lớn hơn timeout SMTP hiện hành; worker chỉ chạy concurrency nhỏ, query có LIMIT |
| Dọn dẹp | Bounded batch tối đa 100 hàng mỗi loại/lượt; bucket quá 48 giờ, challenge kết thúc/hết hạn quá 24 giờ, sự kiện bảo mật quá 90 ngày |

Ngân sách MySQL phải cộng chung qua request mới và resend, không reset theo tiến trình/backend restart. Bucket IP nếu áp dụng đa tiến trình cũng phải dùng MySQL; limiter hiện tại chỉ trong RAM không được coi là đáp ứng hạn mức toàn cục.

Không lưu email/SĐT/IP rõ trong bucket: dùng HMAC có domain riêng trên identifier/IP chuẩn hóa; HMAC vẫn là dữ liệu giả danh cần giới hạn truy cập và lưu giữ. Với tài khoản thật, bucket user ngăn đổi từ email sang SĐT để vượt hạn.

Hết ngân sách theo tài khoản/identifier vẫn trả phản hồi ghi nhận trung tính, không enqueue gửi thật và không tiết lộ nguyên nhân. Chỉ giới hạn IP độc lập với tài khoản mới trả `429` và `Retry-After` công khai. Cooldown của chính challenge đã có cookie được phép hiển thị.

Quota recovery **tách** quota OTP đăng nhập để người biết email không làm cạn ngân sách login OTP. Yêu cầu ở profile khác không được hủy challenge đang dùng; chỉ reset thành công mới vô hiệu toàn bộ challenge recovery của cùng tài khoản. Hạn mức công khai vẫn có rủi ro spam/DoS khôi phục tạm thời; theo dõi trước khi cân nhắc CAPTCHA ở đợt riêng.

## 6. Challenge, cookie và dữ liệu đề xuất

### Proof và trạng thái

- Recovery ID ngẫu nhiên; secret browser tối thiểu 32 byte CSPRNG, DB chỉ giữ SHA-256 secret; so sánh hash constant-time.
- Cookie riêng, ví dụ HTTPS `__Host-tmt_recovery`, HttpOnly/Secure/SameSite Strict/Path `/`; HTTP chỉ loopback trong cấu hình local hiện có, dùng tên local riêng.
- Không dùng cookie refresh, cookie login OTP, grant browser trust hoặc JWT làm proof recovery.
- HMAC mã ràng buộc `PASSWORD_RECOVERY`, ID, user ID, token/email version, generation và mã; key riêng khác JWT/access/OTP login.
- Khi xác minh đúng, tiêu thụ quyền dùng mã và đổi secret sang reset proof ngẫu nhiên mới; proof cũ không reset được.
- State chính: `CODE → VERIFIED → CONSUMED`; có `CANCELLED/EXPIRED/EXHAUSTED`. Mail state riêng: `QUEUED/PENDING_SEND/READY/FAILED/SEND_UNCERTAIN/SKIPPED`.
- Resend chỉ khi ở bước CODE; yêu cầu phải mang expected ID/generation và cookie hợp lệ. Không hồi sinh challenge đã hết hạn, hết lượt hoặc VERIFIED.
- Chỉ được verify khi mã thuộc generation READY hiện hành. Phản hồi mã sai/hết hiệu lực/chưa thể xác minh không tiết lộ trạng thái gửi hoặc account.
- Khi sai, commit bộ đếm trước khi trả lỗi; không rollback mất lần sai.

### Migration tiếp theo

Thư mục database hiện có đến **271**; dự kiến dùng **272**, nhưng phải kiểm tra lại số trống trước khi viết migration.

| Bảng dự kiến | Trường/ý nghĩa chính |
|---|---|
| `auth_password_recoveries` | ID, nullable user ID, identifier HMAC, snapshot token/email version, secret hash, OTP HMAC nullable, generation, attempts, state/mail state, claim/lease, thời hạn mã/quyền reset/toàn vòng, mốc tạo/yêu cầu/xác minh/hoàn tất; không email/SĐT/mật khẩu rõ |
| `auth_recovery_buckets` | Scope và subject HMAC, loại hạn mức, đầu bucket UTC, count; khóa duy nhất để cộng nguyên tử, index cleanup |

`user_id` nullable phục vụ bản ghi trung tính; không tạo user giả. FK/index/kiểu user ID phải khớp schema hiện có. Trường `created_at/updated_at` và chỉ mục theo expiry, user, queue/lease cần có.

Sự kiện cho tài khoản thật dùng `auth_security_events` hiện có: request, send failed/uncertain, verify exhausted, completed/cancelled phù hợp. Bảng này bắt buộc user ID, nên không ghi user `0` hoặc ID giả cho identifier không tồn tại; thống kê chống spam cho nhóm này dựa trên bucket/số đếm tổng đã làm sạch.

Migration tiến tới, chạy lặp được, không DROP/CREATE lại bảng hiện có, không backfill đổi mật khẩu/thu hồi phiên hàng loạt. Không sửa trigger 269/271 nếu kiểm thử xác nhận invariant hiện có đã đủ.

## 7. Transaction hoàn tất reset

1. Đọc liên kết tối thiểu để biết user; khóa user, sau đó challenge, kiểm tra reset proof/expected ID/generation, state VERIFIED, hạn, ACTIVE và snapshot version.
2. Kiểm tra mật khẩu mới hợp lệ và khác mật khẩu hiện tại. Nếu tính bcrypt ngoài transaction, bắt buộc đối chiếu lại password hash/version dưới khóa trước khi ghi; không dùng kết quả đọc cũ.
3. Cập nhật password hash bcrypt và `token_version = token_version + 1`; trigger 269 ghi mốc đổi mật khẩu.
4. Thu hồi rõ ràng mọi `auth_sessions` và `auth_browser_trust` còn hiệu lực của user này, ghi lý do phù hợp. Giữ lịch sử refresh đã dùng theo cơ chế hiện tại.
5. Đánh dấu challenge hiện tại CONSUMED và các recovery khác của user CANCELLED, ngăn mọi việc gửi nền cũ được đưa về READY. Challenge login/đổi mật khẩu hết hạn cũ phải thất hiệu qua version, không giả ghi “đã dùng” cho chúng.
6. Ghi sự kiện hoàn tất vào `auth_security_events` cùng transaction rồi commit.
7. Không tạo session/access/refresh token, không sửa role/status/email và không đánh dấu browser trusted.

Mọi lỗi trước commit rollback toàn bộ, bao gồm thu hồi và sự kiện. Không có trường hợp password đổi nhưng version/challenge chưa đổi. Hai confirm đồng thời chỉ một lần đổi password/version.

Giữ khả năng kiểm tra trạng thái hoàn tất bằng proof đã tiêu thụ trong thời hạn ngắn: proof này chỉ đọc kết quả, không được đặt mật khẩu lần nữa. Confirm lặp trả `RECOVERY_ALREADY_COMPLETED` rõ ràng; FE xác nhận kết quả thực rồi yêu cầu đăng nhập, không phát lại thao tác đổi password.

Không xóa refresh cookie vô điều kiện trong response reset vì cookie có thể thuộc tài khoản khác vừa đăng nhập ở tab khác. Chỉ sau khi đã chứng minh mã/proof, API mới được trả `verifiedUserId` tối thiểu cho FE đối chiếu phiên dưới Web Lock; không trả tên/email/SĐT và không nhận ID này làm input chọn target. FE chỉ cập nhật phiên đang hiển thị nếu đúng tài khoản đã reset; các phiên khác của user bị server từ chối ngay ở request tiếp theo.

SMTP đang bay không thể thu hồi. Nếu email cũ tới sau khi đổi version/reset/hủy, mã trong đó phải không dùng được.

## 8. API dự kiến

Đặt dưới router phiên, ví dụ `/api/auth/session/recovery/*`. Dùng envelope `{ success, data, message, code? }` theo pattern đang có; `success` của request chỉ có nghĩa yêu cầu được ghi nhận.

| Method/path | Input | Kết quả chính |
|---|---|---|
| `POST /request` | `identifier` | `202`, recovery ID/generation/hạn mã/resendAt và cookie; cùng shape cho account không đủ điều kiện |
| `POST /state` | expected recovery ID khi đối soát | Capability enabled; khi cookie + ID đúng thì trả bước/hạn/generation, không trả mail status. Không có ID chỉ trả capability chung; chỉ VERIFIED/CONSUMED có proof đúng mới thêm `verifiedUserId` |
| `POST /verify` | ID, generation, code | Xác minh đúng → VERIFIED + reset proof cookie; không access token |
| `POST /resend` | ID, generation | `202` khi ghi nhận generation mới; cooldown và tổng attempts giữ đúng |
| `POST /confirm` | ID, generation, new password | Commit một lần → hoàn tất; không nhận user ID/email/role từ client để chọn target |
| `POST /cancel` | ID, generation | Hủy đúng challenge và xóa đúng cookie recovery; không đụng cookie phiên/OTP/trust |

- Mọi thao tác dùng Origin chính xác, `X-TMT-Session: 1`, credential cookie, `Cache-Control: no-store`; không cho Bearer/query token thay recovery proof.
- Gọi qua `/api` cùng origin, không qua interceptor tự refresh/logout khi `401` của recovery; không tự retry thao tác ghi.
- Expected ID/cookie không khớp: từ chối, không xóa cookie mới. Response đến muộn không tự hồi sinh state FE.
- `400`: input sai hoặc mã không xác minh được; thông điệp chung cho wrong/expired/unavailable code.
- `401`: thiếu/sai proof; `409`: generation xung đột hoặc đã hoàn tất; `429`: IP/cooldown phù hợp; `503`: DB hoặc tính năng/dịch vụ không khả dụng toàn cục.
- Không tự ánh xạ lỗi SMTP của một account thành public `503`.
- State CONSUMED cho phép đối soát có proof và ID tối thiểu nêu trên, không trả bí mật hoặc hồ sơ tài khoản; sau hạn proof chỉ báo hết hiệu lực.
- Swagger phải mô tả rõ `202 ≠ mail delivered`, lỗi, cookie/header, retry và tính một lần.

## 9. Cấu hình và trường hợp mất email

### Cấu hình đề xuất

- `AUTH_PASSWORD_RECOVERY_ENABLED=false` mặc định.
- `PASSWORD_RECOVERY_HMAC_SECRET`: riêng 64 ký tự hex, backend-only; không đưa vào `VITE_*`, Git, ảnh chụp hoặc log.
- Bật cần: phiên thông thường, SMTP hợp lệ và schema 268–272 theo phiên bản migration thực tế. Không cần cờ mở khóa local hoặc DB test chuyên dụng để người dùng thử local.
- Logic recovery không dùng login OTP làm điều kiện thay thế. Có thể kiểm thử recovery trên DB test chưa bật policy OTP, nhưng tuyệt đối không tắt OTP trên DB đã ghi mốc bắt buộc.
- Tắt recovery chỉ dừng yêu cầu mới/xác minh/confirm và worker của tính năng này, không nới login. Trước khi bật lại, bắt buộc hủy có kiểm soát challenge CODE/VERIFIED còn mở, không đổi mật khẩu/version tài khoản; ghi rõ và kiểm thử thao tác này trong runbook triển khai.
- Thiếu schema/secret/SMTP khi cờ bật phải lỗi startup có mã an toàn; không fallback sang mật khẩu mặc định, mã cố định hoặc bỏ xác minh.
- Trước khi đổi HMAC secret cũng phải hủy challenge CODE/VERIFIED còn mở. Không giả định đổi HMAC key tự vô hiệu reset proof đã xác minh vì proof này dùng hash của secret ngẫu nhiên. Không ảnh hưởng key/session/login OTP; hết sự cố gửi mail vẫn phải giữ chính sách OTP hiện có.

### Mất email

1. SUPER_ADMIN xác minh người yêu cầu qua quy trình ngoài ứng dụng đã thống nhất; không dùng việc biết SĐT/tên/mã đề xuất làm bằng chứng duy nhất.
2. Đối chiếu quyền và thao tác hỗ trợ qua cơ chế quản trị hiện có; không thêm endpoint công khai đổi email hoặc cấp bypass.
3. Nếu thay email sau xác minh, phải tăng email/token version và làm mất hiệu lực phiên/trust/challenge cũ; email mới phải đi qua xác minh thực sự.
4. Không gửi mật khẩu rõ qua mail/chat và không dùng mật khẩu mặc định. Chưa xây màn hình support mới trong lát này.
5. Nếu chỉ còn một SUPER_ADMIN và cũng mất email, chuyển người chịu trách nhiệm vận hành xử lý theo runbook riêng có phê duyệt; không tự mở đường cửa hậu hoặc tắt OTP.

## 10. Các lát triển khai và file dự kiến

Mỗi lát có kiểm thử rồi mới sang lát phụ thuộc; chưa tạo các file mới dưới đây ở giai đoạn lập kế hoạch.

| Lát | Công việc và vị trí | Điều kiện qua |
|---|---|---|
| 1 — Schema/config | Migration mới trong `database/`; `passwordRecoveryConfig.js` trong module identity; `.env.example`, Compose truyền cờ/key | Migration chạy hai lần; startup đúng bật/tắt/thiếu cấu hình; không chạm password/phiên hiện có |
| 2 — Domain recovery | `passwordRecoveryService.js`, dùng helper crypto/giao dịch/chuẩn hóa hiện có khi phù hợp; bổ sung helper chung chỉ khi có tái sử dụng thật | Test proof, generation, expiry, quota và atomic reset đạt |
| 3 — Gửi nền/cleanup | `passwordRecoveryWorker.js`, SMTP adapter hiện có, worker startup và cleanup auth hiện có | QUEUED bền vững, crash/lease được xử lý rõ, không mã rõ trong DB/log, không gửi job cũ |
| 4 — API | `passwordRecovery.routes.js`, nối router phiên, Swagger, limiter | Same-origin/header/cookie/no-store; decoy và account thật không lộ mail/account status |
| 5 — Frontend | `ForgotPasswordPage.jsx`, client/state recovery riêng trong identity, link LoginPage, route App và ẩn chatbot trên trang recovery | Thử browser đủ 4 bước, F5, nhiều tab, response cũ, timeout và account switch |
| 6 — Nghiệm thu local | Unit + integration MySQL/SMTP capture + browser rồi mới mail thật có đồng ý | Ma trận mục 11 đạt; backup/triển khai local có kiểm soát |
| 7 — Server | Đối chiếu migration, HTTPS, SMTP, cờ/key, build/recreate và theo dõi | Checklist server được xác nhận riêng; không suy từ local PASS |

Không đổi cấu trúc cả module identity, refactor toàn bộ router, làm lại login OTP hoặc dùng queue CRM/Sheet để gửi thư khôi phục.

## 11. Ma trận nghiệm thu bắt buộc

| Nhóm | Ca phải kiểm tra | Kết quả mong đợi |
|---|---|---|
| Luồng chính | Yêu cầu bằng email; bằng SĐT dạng 0/84/+84; mật khẩu chưa/quá 90 ngày | Gửi tới email đã lưu, mã đúng đặt mật khẩu được, mốc 90 ngày bắt đầu lại, không auto login |
| Không đủ điều kiện | Không tồn tại, LOCKED, thiếu email, nhiều user khớp SĐT | Cùng HTTP/body shape/cookie metadata trước xác minh; không gửi email và không đổi DB tài khoản |
| Chống dò | Không email mask/user ID/role; không endpoint trả SENT/FAILED; request không đợi SMTP | Không có tín hiệu account rõ ràng từ nội dung hoặc thời gian gửi mail |
| Mã/proof | Sai, hết hạn, replay, thiếu cookie, profile khác, mã LOGIN dùng cho recovery và ngược lại | Đều bị chặn; lần sai commit; không cấp phiên |
| Resend/quota | Mã cũ, generation cũ, sai cộng dồn; đổi email sang SĐT; restart backend | Không vượt ngân sách, không reset attempts/hạn tổng, không cạn quota OTP login |
| Worker | SMTP reject/timeout, DB lỗi finalize, crash trước/sau SMTP, restart còn QUEUED, lease hết | Lỗi được ghi an toàn; không giả READY, không tự gửi lại khi chưa rõ; job cũ không hồi sinh |
| Giao dịch | Hai confirm; verify/resend race; đổi email/password/status/revoke-all giữa luồng | Tối đa một lần đổi password/version; lỗi rollback; challenge stale không dùng được |
| Thu hồi | Access/refresh/JWT cũ, trust của mọi profile, challenge hết hạn/login cũ | Đúng user bị vô hiệu ngay theo cơ chế server; đăng nhập mới phải OTP theo policy |
| Chống phá phiên | Request/sai mã/cancel; user A active trong khi reset B | Không thu hồi khi chỉ yêu cầu; không xóa token/cookie/phiên của A |
| Frontend | Click/nút, API thực, thông báo, disabled/cooldown, lỗi mạng, F5, nhiều tab, màn hình hẹp | Không lỗi runtime, không mất dấu kết quả đã commit, không stale response chuyển bước nhầm |
| Bí mật | DB, logger, access log, mail capture/test report/trace, storage | Không mã/mật khẩu/proof/key hoặc thông tin liên hệ thật trong log/artifact |
| Hồi quy | Login thường/OTP/trust, đổi mật khẩu hết hạn/cá nhân, refresh/logout, quản lý phiên, media/download | Giữ hợp đồng/quyền hiện có, không regress |

### Thứ tự chạy kiểm thử

1. Unit tập trung cho config/service/FE recovery; dùng fake clock thay vì sửa đồng hồ hệ thống.
2. Integration MySQL tạm trong harness auth hiện có: áp dụng migration hai lần, SMTP capture trong bộ nhớ, fixture giả, tự dọn. Không mail thật.
3. Browser thật nối backend test + DB tạm, kiểm tra route/giao diện/API và các ca race. Test mock UI bổ sung lỗi mạng/stale responses nhưng không thay cho E2E thật.
4. Chạy hồi quy `npm --prefix backend run test:auth:integration`; dùng các cờ browser/media đã có khi đã nối test recovery. Build frontend và kiểm tra backend startup.
5. Sau khi đạt mới thử local DB hiện tại bằng tài khoản fixture được phép, người dùng đồng ý người nhận thư thật. Không kiểm thử spam/quota/khóa hoặc reset tài khoản thật tự động.

Tất cả bằng chứng ghi `PASS / FAIL / CHƯA KIỂM TRA`; tài liệu này chưa xác nhận bất kỳ ca recovery nào đã PASS.

## 12. Bật local, server và xử lý sự cố

### Local trên DB hiện tại

- [ ] Duyệt phương án gửi nền, các ngưỡng mục 5 và runbook hỗ trợ mất email.
- [ ] Hoàn tất lát 1–5 và test cô lập, xác nhận migration number/checksum cuối cùng.
- [ ] Backup DB và cấu hình hiện tại, kiểm tra khả năng khôi phục; không đưa backup vào Git.
- [ ] Áp dụng riêng migration recovery đã duyệt; kiểm tra schema/trigger. Không chạy mọi migration pending ngoài phạm vi.
- [ ] Tạo key riêng và bật recovery bằng cấu hình thường, giữ nguyên session/OTP/trust và worker nghiệp vụ đang dùng.
- [ ] Build/recreate đúng frontend/backend cần thiết, không `down -v`, không xóa upload/MySQL volume.
- [ ] Test thư thật với người nhận đồng ý: account fixture → code → reset → login + OTP; kiểm tra phiên/trust cũ bị thu hồi và tài khoản khác không ảnh hưởng.
- [ ] Dọn đúng fixture/challenge test; giữ sự kiện cần thiết theo retention. Không thu hồi hàng loạt user hiện hữu chỉ để bật recovery.

### Server

Thực hiện sau local, theo mục 1.5 của [checklist deploy](./Huong_dan_deploy_va_cap_nhat_VPS.md). Kiểm tra đúng HTTPS/origin/cookie, SMTP outbound và email thật riêng trên server. `update.sh` có thể chạy mọi migration pending, phải đối chiếu trước.

Không upload `.env` local lên server; cấp key/cờ backend trên server. Nếu thêm Vite capability/build config thực tế, ghi rõ cần rebuild thay vì chỉ restart. Không đưa key recovery ra frontend.

### Go/no-go và sự cố

- Không bật nếu có lỗi cross-account, replay, lộ identifier, secret/OTP trong log, reset không nguyên tử hoặc thu hồi phiên không đủ.
- SMTP lỗi: dừng mở rộng, kiểm tra mã lỗi/provider; không tạo mã cố định, reset tay hàng loạt hoặc tắt OTP.
- Lỗi recovery có thể tạm tắt **riêng recovery** và hủy challenge còn mở trước khi bật lại; login/session/OTP vẫn giữ nguyên.
- Request confirm chưa rõ kết quả: kiểm tra trạng thái bằng proof hoặc thử đăng nhập có kiểm soát, không reset liên tục.
- Ưu tiên sửa tiến tới. Không rollback DB cũ đè dữ liệu nghiệp vụ mới và không lùi image về phiên bản không hiểu policy OTP.

## 13. Thứ tự thực hiện đề nghị

1. Duyệt kế hoạch, đặc biệt gửi nền + thông báo có điều kiện và hạn mức.
2. Triển khai schema/config và service/backend cùng test giao dịch.
3. Nối gửi nền/API/frontend, kiểm tra browser thật và hồi quy.
4. Backup rồi bật local trên DB hiện tại, thử email thật có kiểm soát.
5. Người dùng nghiệm thu, sau đó mới lập lệnh triển khai cụ thể theo hiện trạng server.

**Không tự bật tính năng hoặc áp dụng migration trên DB đang dùng chỉ vì source/tài liệu đã được cập nhật.**

## 14. Cấu hình vận hành cho bản triển khai

### 14.1 Chuẩn bị trước khi bật

Feature flag mặc định **false** trong `.env.example` và hai Compose. Secret chỉ truyền tới backend; frontend đọc capability từ API, không nhận secret hoặc dùng cờ Vite recovery riêng.

1. Hoàn tất các kiểm thử cô lập và đối chiếu kết quả nghiệm thu thực tế.
2. Backup DB/cấu hình và kiểm tra các migration pending; áp dụng migration recovery đã duyệt qua quy trình tracking hiện có. Không chạy mọi migration pending một cách mặc định.
3. Tạo `PASSWORD_RECOVERY_HMAC_SECRET` bằng CSPRNG, 64 ký tự hex, khác JWT/access/login OTP; lưu vào `.env` backend bằng công cụ quản lý bí mật, không in/chia sẻ key.
4. Giữ `AUTH_SESSION_ENABLED=true`, SMTP cấu hình hợp lệ, HTTPS/origin chính xác trên server. HTTP chỉ cho loopback local theo cấu hình phiên hiện có.
5. Đặt `AUTH_PASSWORD_RECOVERY_ENABLED=true`, build/recreate backend/frontend đã đổi; không cần đổi cờ OTP/trust, không xóa volume.
6. Kiểm tra health, capability và email thật với tài khoản/người nhận được phép. Chưa có nghiệm thu mail thật nếu chỉ chạy SMTP capture.

Dev Compose truyền tường minh hai biến recovery; production Compose vẫn dùng `.env` backend và các giá trị mặc định an toàn. Không copy nguyên `.env` local lên server.

Sau backup và kiểm tra schema, có thể cấu hình **riêng HTTP loopback local** bằng helper từ root repo:

```powershell
node backend\scripts\configure-session-local.js --apply --origin=http://localhost:5173 --enable-password-recovery
```

Helper sinh key recovery khi chưa có, kiểm tra key hiện có trước khi tái sử dụng, không tự xoay key hoặc tắt OTP/trust, không in key. Helper không migrate, gửi email hoặc recreate container. Không dùng cho production; cấu hình HTTPS/secret trên server theo quy trình triển khai riêng.

### 14.2 Dừng tính năng hoặc thay secret

- Tắt riêng `AUTH_PASSWORD_RECOVERY_ENABLED`, dừng/recreate backend để worker recovery không tiếp tục nhận việc.
- Hủy có kiểm soát challenge CODE/VERIFIED còn mở trước khi bật lại hoặc thay key; không tăng version/mật khẩu user và không sửa session/trust chỉ để bảo trì recovery.
- Đổi HMAC key không tự hủy reset proof VERIFIED đã phát; bước hủy challenge là bắt buộc.
- Giữ nguyên session/OTP/trust và key của các phân hệ đó. Không dùng rollback password-only để chữa lỗi gửi thư.
- Email đang được SMTP xử lý có thể vẫn tới, nhưng challenge đã hủy không được xác minh hoặc reset.

Script bảo trì là `backend/scripts/cancel-password-recoveries.js`. Chạy mặc định để xem số challenge đang mở, thêm `--apply` mới ghi hủy. Script không đổi mật khẩu, phiên hoặc browser trust:

```powershell
node scripts\cancel-password-recoveries.js
node scripts\cancel-password-recoveries.js --apply
```

Chạy từ thư mục backend với môi trường backend đã được cấp đúng. Guard chỉ coi là local khi cả DB host và session origin đều loopback; DB service tên `mysql` bên trong Docker cũng thuộc nhánh cần xác nhận rõ `--confirm-production`, kể cả khi UI chạy trên localhost. Không thêm cờ này chỉ để bỏ qua lỗi mà chưa đối chiếu đích DB. Với môi trường đó, xem trước rồi mới ghi:

```bash
node scripts/cancel-password-recoveries.js --confirm-production
node scripts/cancel-password-recoveries.js --confirm-production --apply
```

Các lệnh trên là hướng dẫn bảo trì, chưa được chạy trên DB local/server đang dùng. Phải dừng mọi worker recovery trước; không đồng thời bật lại hoặc thay key trong khi hủy. Không chạy script từ container backend đã dừng bằng `exec`; dùng môi trường bảo trì được cấp đúng env hoặc container chạy một lần sau khi đã đối chiếu Compose/DB.

### 14.3 Bằng chứng nghiệm thu

Đã triển khai migration `272-password-recovery.sql`, service/router/config/worker recovery, script hủy challenge, frontend `/forgot-password` và link có capability tại login. API có Swagger; frontend không gửi Bearer cho recovery và không tự retry reset. Ngân sách gửi/sai/IP dùng bucket MySQL cửa sổ trượt theo phút, khóa chung mỗi subject/kind để không vượt quota khi đồng thời; có thể chờ thêm tối đa khoảng một phút ở ranh giới cửa sổ.

| Kiểm tra ngày 08/12/2026 | Kết quả | Phạm vi/giới hạn |
|---|---|---|
| Unit config recovery + coordinator recovery/session + session request | **27/27 PASS** | Tắt/bật, key/mail/session, chuẩn hóa identifier, metadata không bí mật, stale response, mạng chưa rõ kết quả, refresh/activity/logout và bearer |
| MySQL Docker tạm + SMTP capture + browser thật, bật cả ba cờ browser | **1/1 integration tổng hợp PASS**, khoảng 59 giây | Bao gồm recovery thực qua UI/API/DB, không auto login; hồi quy session/OTP/trust và media. Số đếm 1 là test tổng hợp có nhiều assertion, không phải chỉ một nhánh nghiệp vụ |
| Migration 269–272 bằng MySQL CLI trên DB tạm | **PASS**, mỗi migration chạy hai lần | Không áp dụng lên DB đang dùng |
| Hai suite Playwright recovery trên Vite phiên thông thường | **8/8 PASS** | API giả lập: F5, confirm mất response không phát lại, nhiều tab, feature disabled/lỗi capability/retry, metadata hỏng, rời recovery kiểm tra phiên cũ và giữ tài khoản khác |
| Production frontend build | **PASS** | Không cần cài dependency mới |
| Hai Compose `config --quiet` | **PASS** | Không in cấu hình đã resolve hoặc secret |

Lệnh kiểm thử unit:

```powershell
node --test backend\tests\passwordRecoveryConfig.test.js frontend\src\features\identity\recoveryCoordinator.test.js frontend\src\features\identity\sessionCoordinator.test.js frontend\src\features\identity\sessionRequest.test.js
```

Integration tự tạo/dọn MySQL riêng, cần image `mysql:8.0.44-debian`, dependency frontend/backend và Playwright Chromium:

```powershell
$env:RUN_PASSWORD_RECOVERY_BROWSER_TEST='1'
$env:RUN_AUTH_SESSION_BROWSER_TEST='1'
$env:RUN_AUTH_MEDIA_BROWSER_TEST='1'
npm --prefix backend run test:auth:integration
```

Playwright mock cần Vite local với `VITE_API_URL=/api`, `VITE_AUTH_SESSION_ENABLED=true`, các cờ local-test/manual tắt. Dùng cổng riêng, sau đó:

```powershell
$env:E2E_BASE_URL='http://127.0.0.1:5197'
npx playwright test FE-password-recovery --project=chromium --workers=1 --trace=off
```

Không truyền đường dẫn Windows có dấu `\` làm regex selector Playwright; dùng prefix tên suite ở trên. Dừng đúng Vite test sau khi hoàn tất; không dừng dev server của người khác.

**Chưa nghiệm thu:** SMTP thật cho recovery trên local/server; quy trình support mất email; kill/restart tiến trình worker khi SMTP đang bay; guard production của script trên server. Lease hết hạn và lỗi gửi đã được giả lập trên DB thật. Browser thật dùng backend/DB tạm đã hoàn tất reset, nhưng ca tài khoản A đang đăng nhập trong UI khi reset B mới có browser API giả lập kết hợp kiểm tra backend giữ phiên khác, chưa là một ca browser end-to-end thống nhất với backend thật.

Backend reset ghi timestamp mật khẩu tường minh đồng thời giữ trigger 269; tăng version đúng một lần đã được kiểm thử. Schema startup kiểm tra các bảng/cột và trigger bảo mật cần thiết. SMTP gửi ngoài transaction; worker được kiểm thử qua service trong tiến trình test, không có mail queue lưu mã rõ.

Các ô nghiệm thu local/server tại mục 12 không tự chuyển PASS. Không thay `.env`, reset tài khoản thật, áp dụng schema trên DB đang dùng, gửi email thật hoặc chạy script hủy trên DB thật trong đợt triển khai code này.

### 14.4 Bật Docker local để người dùng thử

Theo yêu cầu sau khi người dùng đã migrate và rebuild Docker, đã:

- Đối chiếu stack `docker-compose.simple.yml`, origin `http://localhost:5173`, DB backend trỏ đúng container MySQL local; xác minh schema/policy/trigger recovery bằng truy vấn chỉ đọc.
- Kiểm tra không có challenge CODE/VERIFIED đang mở trước khi bật. Không chạy lại migration hoặc script hủy.
- Sao lưu riêng DB và `.env` ngoài Git trước thay đổi.
- Chỉ thêm/bật hai cấu hình recovery và tạo key riêng; đối chiếu bảo đảm mọi cấu hình cũ, gồm session/OTP/trust/SMTP, giữ nguyên.
- Recreate riêng backend, không đụng MySQL/frontend/volume hoặc môi trường auth thử khác. Frontend đã được rebuild trước đó; capability runtime không cần rebuild thêm.
- Xác nhận backend health, capability cùng origin và browser thật: login có link **Quên mật khẩu?**, bấm mở `/forgot-password`, ô email/SĐT và nút gửi khả dụng.
- Kiểm thử helper cấu hình trên fixture `.env` tạm: sinh/tái sử dụng key, giữ cấu hình cũ, từ chối key trùng hoặc origin ngoài loopback; **3/3 test config PASS** (hai test cũ và một test helper mới).

**Chưa gửi email thật hoặc đặt lại mật khẩu bất kỳ tài khoản nào.** Người dùng tự thử từ link ở login; kiểm tra cả Inbox và Spam. Khi đặt mật khẩu thành công, mọi phiên/trust cũ của đúng tài khoản đó sẽ bị thu hồi theo thiết kế. Production vẫn là bước triển khai/nghiệm thu riêng, không dùng `.env` local để upload.
