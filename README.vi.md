<div align="center">

<img src="site/assets/rewa.png" alt="Logo REWA" width="96" height="96">

# REWA: Rewrite Anything

**Viết lại cả dự án sang ngôn ngữ khác bằng agent của bạn, và thấy từng lời gọi mà bản mới chạy khác bản gốc.**

REWA chia dự án thành nhiều phần, agent của bạn giao mỗi phần cho một agent phụ. Mỗi phần chạy trên cùng đầu vào với bản gốc. REWA chỉ ra đúng lời gọi bị khác, kết quả của bản gốc và kết quả của bản mới.

<p><a href="README.md">English</a> · Tiếng Việt</p>

</div>

## Ví dụ

Hàm TypeScript này cắt tiêu đề còn 12 ký tự.

```ts
export function shorten(title: string): string {
  return title.length > 12 ? title.slice(0, 12) + "..." : title;
}
```

Bản Rust dưới đây biên dịch được và nhìn qua thì đúng.

```rust
pub fn shorten(title: &str) -> String {
    if title.len() > 12 {
        title.chars().take(12).collect::<String>() + "..."
    } else {
        title.to_string()
    }
}
```

REWA chạy cả hai và tìm ra chỗ khác.

```bash
rewa gate --port-dir rust-port --approve
```

```text
✗ 1 of 2 functions differs   typescript -> rust   594 cases   2.4 s

✗ shorten   76 of 310 cases differ
    shorten("Crème brûlée")   original returns "Crème brûlée", port returns "Crème brûlée..."

✓ 1 matches: stars

Next: fix shorten in rust-port/src/lib.rs, then run the same command again.
Every differing call: .rewa/last/report.md   Data: .rewa/last/report.json
```

Trong Rust, `len()` đếm byte. Trong TypeScript, `length` đếm đơn vị UTF-16. Sửa xong, chạy lại đúng lệnh đó thì REWA in ra:

```text
✓ PASSED   2 of 2 functions match   typescript -> rust   594 cases   2.4 s
```

## Cài đặt

Máy cần có [Node.js](https://nodejs.org/en/download) 22 trở lên và trình biên dịch hoặc môi trường chạy của cả hai ngôn ngữ. Linux và Windows được kiểm tra ở mọi thay đổi. macOS được kiểm tra theo lịch và chưa phải là cổng phát hành. Chạy lệnh này trong thư mục dự án. Các bản beta được đăng với nhãn `latest`, nên lệnh này luôn cài bản mới nhất.

```bash
npx -y rewa-agents setup
```

Lệnh này tìm 32 agent mà REWA hỗ trợ trên máy, chẳng hạn Claude Code, Codex và Cursor. Nó cho bạn xem những tệp sẽ thay đổi và hỏi lại trước khi ghi. Mở lại agent rồi nhắn:

Bốn agent còn nhận REWA như một plugin, với cùng các skill và cùng máy chủ MCP. Dùng `/plugin install rewa --marketplace ducvuathuduc/rewa` cho Claude Code và `codex plugin marketplace add ducvuathuduc/rewa` cho Codex. Cursor đọc thư mục `plugins/cursor` của repo, và mọi agent đọc định dạng Agent Plugins đọc `plugins/portable`. [Mọi cách cài đặt](docs/agents.md).

> Dùng REWA viết lại dự án này bằng Rust.

Với một thư viện hoặc vài hàm, hãy nhắn:

> Dùng REWA chuyển package này sang Go.

Bạn có thể chọn bất kỳ ngôn ngữ nào trong bảng bên dưới. Nếu đã có sẵn bản port, hãy nhắn:

> Dùng REWA kiểm tra bản port trong thư mục rust-port so với package này.

Muốn xem REWA bắt một lỗi cài sẵn trước đã, hãy chạy bản demo. Máy cần có Go.

```bash
npx -y rewa-agents demo
```

## Viết lại cả dự án

Agent của bạn điều phối công việc. Bạn cũng có thể tự chạy các bước đó:

```bash
rewa rewrite start --to go
rewa rewrite next
```

1. **Lên kế hoạch.** REWA xếp thứ tự các package, để mỗi package đứng sau những package mà nó dùng.
2. **Giao việc.** `next` in ra mỗi dòng một phần có thể viết ngay. Mỗi agent phụ nhận một dòng.
3. **Kiểm tra.** Một phần chỉ xong khi các hàm của nó trả lời giống bản gốc.
4. **Hoàn tất.** REWA so cả chương trình với bản gốc: dòng lệnh, máy chủ và trang web.

```text
✓ PASSED   shop in Go does what the original does in every compared case

5 of 5 packages done, 8 functions compared in 4,560 calls, 18.2 s.
Only compiled, nothing in them was called: labels, main
```

Đây là một dự án mẫu nhỏ có năm package. Trang [Rewrite a whole project](site/docs-src/rewrite.md) giải thích từng bước.

## REWA làm việc thế nào

1. **Lên kế hoạch.** REWA in ra khai báo mà mỗi hàm công khai cần có trong bản port. REWA cũng chỉ ra những lời gọi trong mã của bạn sẽ chạy khác ở ngôn ngữ mới.
2. **Viết.** Agent viết trọn bản port trong một thư mục riêng.
3. **Chạy cả hai.** REWA gọi từng hàm công khai ở cả hai chương trình. Đầu vào lấy từ bài kiểm thử của bạn, các giá trị biên, hằng số trong mã nguồn và giá trị ngẫu nhiên có seed.
4. **So sánh.** REWA so giá trị trả về, lỗi, tham số bị thay đổi và nội dung in ra. Nó nêu tên từng hàm khác bản gốc và từng hàm chưa được kiểm tra.

## Ngôn ngữ

| Ngôn ngữ | Bản gốc | Bản port | Máy cần có |
| --- | :---: | :---: | --- |
| TypeScript | ✓ | ✓ | Node.js 22 trở lên |
| JavaScript | ✓ | | Node.js 22 trở lên |
| Python | ✓ | ✓ | Python 3 |
| Go | ✓ | ✓ | Go 1.23 trở lên |
| Rust | ✓ | ✓ | `rustc`, `cargo` và một trình liên kết |
| Java | ✓ | ✓ | JDK 21 trở lên |
| Kotlin | ✓ | ✓ | JDK 21 trở lên và `kotlinc` |
| C# | ✓ | ✓ | .NET SDK 8 trở lên |
| C++ | ✓ | ✓ | `clang++`, `g++` hoặc Zig, hỗ trợ C++20 |
| PHP | ✓ | ✓ | PHP 8.2 trở lên |
| Ruby | ✓ | ✓ | Ruby 3.2 trở lên |
| Dart | ✓ | ✓ | Dart SDK 3.4 trở lên |
| Rattle | | thử nghiệm | Chỉ từ TypeScript và Python, trên Linux x86-64 với `REWA_RATTLE_HOME` đã đặt |

Mỗi ngôn ngữ gốc đi được với mọi ngôn ngữ đích khác nó. `rewa doctor` cho biết máy còn thiếu gì và cách cài.

Ba loại kiểm tra sau không phụ thuộc vào bảng trên:

- Chương trình dòng lệnh viết bằng hai ngôn ngữ bất kỳ: `rewa app` so tham số, stdin, tệp, mã thoát, stdout và stderr.
- Ứng dụng web: `rewa web` ghi lại những gì trang web làm trong trình duyệt rồi lặp lại trên bản viết lại.
- Máy chủ web viết bằng hai ngôn ngữ bất kỳ: `rewa http` so mã trạng thái, header, cookie, chuyển hướng, nội dung và tệp.

Sau đó `rewa measure` so thời gian, bộ nhớ và dung lượng của máy chủ hoặc chương trình đã qua kiểm tra.

## Kết quả đo

Các con số này lấy từ những bộ đo nằm ngay trong repo. Mỗi trang có cách đo, tệp kết quả và giới hạn.

### Mười dự án thật, viết lại bằng Rust

Một coding agent viết lại mười chương trình mã nguồn mở bằng REWA: json-server, http-server, semver, mustache.js, js-yaml, tabulate, markdown2, pyfiglet, httpbin và sqlparse.

| Chỉ số | Kết quả |
| --- | ---: |
| Cách khởi chạy hoặc gọi chương trình khớp ở mọi trường hợp đã so | 45 trên 45 |
| Dự án đạt toàn bộ kiểm tra, với mọi hàm của thư viện | 5 trên 10 |
| Thời gian chạy lệnh, so với bản gốc | nhanh hơn 3,1 đến 24 lần |
| Dung lượng để phát hành | nhỏ hơn 4 đến 55 lần |

Sau lượt đầu, các agent thứ hai vẫn tìm ra 219 kiểu đầu vào mà bản port chạy khác. Phần lớn đã được sửa, và giờ REWA tự thử nhiều kiểu trong số đó. Phần ứng dụng máy tính để bàn của OpenCode cũng được viết lại.

Giới hạn: một máy tính xách tay Windows, và cùng loại agent viết mã lẫn tìm lỗi. [Toàn bộ kết quả, cùng những chỗ còn khác](bench/rewritten-projects/README.md)

### Ma trận ngôn ngữ

Một thư viện chín hàm, viết tay bằng từng ngôn ngữ. Mỗi cặp ngôn ngữ có một bản port đúng và một bản port cài sẵn chín lỗi.

| Chỉ số | Kết quả |
| --- | ---: |
| Số cặp ngôn ngữ | 110 |
| Bản port đúng được cho qua | 110 trên 110 |
| Bản port sai lọt qua | 0 |
| Lỗi cài sẵn được REWA nêu tên | 990 trên 990 |
| Số lời gọi đã so | 983,093 |
| Thời gian trung vị cho chín hàm | 22.4 giây |

Giới hạn: chỉ chín hàm nhỏ, do chính tác giả REWA viết, và chỉ đo trên Windows. [Cách đo và kết quả](bench/language-matrix/README.md)

### Độ chính xác của lệnh gate

85 trường hợp thật thu thập trong lúc xây dựng REWA, gồm cả những bản port sai từng lọt qua.

| Chỉ số | Kết quả |
| --- | ---: |
| Bản port sai bị chặn | 51 trên 53 |
| Bản port sai lọt qua | 0 |
| Bản port đúng được cho qua | 29 trên 29 |
| Bản port đúng bị đánh trượt | 0 |
| Không kết luận được | 2 |

REWA cũng chặn 19 trên 20 thay đổi nhỏ cài vào bản Rust của gói npm `compare-versions`.

Giới hạn: REWA đã được sửa dựa trên chính các trường hợp này, nên chúng nói rất ít về mã mà REWA chưa từng gặp. [Độ chính xác](bench/gate-accuracy/README.md) · [Thay đổi nhỏ trong Rust](bench/rust-mutants/README.md)

### Agent làm một mình và agent dùng REWA

Cùng một agent, một mô hình, một đề bài: một lần làm một mình, một lần có cài REWA. Cả hai bản port được chấm bằng bộ kiểm tra ẩn.

Cùng một coding agent chuyển bốn gói npm nhỏ sang Go và Rust, 14 lần tự làm và 12 lần có REWA.

| | Agent tự làm | Agent có REWA |
| --- | --- | --- |
| Bản port hoàn thành | 14 | 12 |
| Bản port khớp bản gốc trên mọi lời gọi REWA thử | 7 | 10 |
| Bản port còn điểm khác mà không ai nhận ra | 7 | 2 |

Các điểm khác tuy nhỏ nhưng có thật: trả về chuỗi rỗng ở chỗ bản gốc báo lỗi, hoặc ghi nửa ký tự emoji theo cách khác. Bộ kiểm tra ẩn của phép so sánh đã bỏ sót chúng.

Giới hạn: vài đề bài và vài lượt chạy mỗi bên chỉ cho biết chuyện đã xảy ra ở đây. Kết quả của bạn có thể khác. Khi agent tự viết đúng ngay từ đầu, REWA chỉ làm tốn thêm thời gian và token. [Cách đo và mọi lượt chạy](bench/agent-ab/README.md)

### Tốc độ

| Việc | Thời gian |
| --- | ---: |
| Kiểm tra năm hàm Rust ở bản 0.2.0-beta.2 | 195 giây |
| Cũng việc đó ở bản này | 6,4 giây |
| Một hàm TypeScript nhỏ so với bản Rust | khoảng 4 giây |

## Các lệnh

| Lệnh | Tác dụng |
| --- | --- |
| `rewa` | Mở màn hình chính: gõ `/` để chọn lệnh, hoặc viết điều bạn muốn |
| `rewa rewrite start --to go` | Lên kế hoạch viết lại cả dự án |
| `rewa plan --pair "typescript->rust"` | In ra những gì bản port cần, trước khi bạn viết |
| `rewa gate --port-dir <port> --approve` | Kiểm tra mọi hàm công khai của bản port |
| `rewa app replay --config rewa.app.json` | Kiểm tra một chương trình dòng lệnh |
| `rewa http check --config rewa.http.json` | So hai máy chủ web |
| `rewa measure` | So tốc độ, bộ nhớ và dung lượng |
| `rewa web check --config rewa.web.json` | Kiểm tra một ứng dụng web trong trình duyệt |
| `rewa pairs` | In bảng ngôn ngữ |
| `rewa doctor` | Liệt kê trình biên dịch và môi trường chạy đã sẵn sàng |
| `rewa setup` | Kết nối với agent của bạn |
| `rewa mcp` | Cung cấp năm trong số các lệnh kiểm tra này cho agent qua MCP |

Nếu chưa cài REWA vào máy, hãy viết `npx -y rewa-agents` thay cho `rewa`. `--approve` cho phép REWA chạy cả bản gốc lẫn bản port, nên chỉ dùng với mã bạn tin cậy.

`rewa gate` thoát với mã 0 khi bản port đạt và mã 1 khi bản port chạy khác hoặc không biên dịch được. Mã 3 nghĩa là còn phần chưa được kiểm tra. [Mọi lệnh, cờ và mã thoát](docs/usage.md)

## Những gì REWA không kiểm tra

- Đầu vào chưa chạy tới. Kết quả "passed" dựa trên các lần chạy thử, không phải một chứng minh.
- Phương thức của lớp, trừ khi bản gốc là TypeScript, JavaScript hoặc Python và bản port là Rust. REWA ghi chúng là chưa kiểm tra và thoát với mã 3.
- Thứ tự phần tử trong map, nội dung một hàm ghi ra stderr, tệp do hàm ghi và tốc độ của hàm.

REWA không phải môi trường cách ly. Cả hai chương trình chạy với quyền của bạn.

## Tài liệu

Các trang dưới đây viết bằng tiếng Anh.

- [Tra cứu lệnh](docs/usage.md)
- [Cài đặt cho từng agent](docs/agents.md)
- [Nâng cấp từ phiên bản cũ hơn](docs/upgrade.md)
- [Một lượt gate chạy ra sao và cách thêm ngôn ngữ](docs/architecture.md)
- [Mọi tài liệu](docs/README.md) · [Trang web](https://rewriteanything.tech/) · [Nhật ký thay đổi](CHANGELOG.md)

## Giấy phép

[MIT](LICENSE) · [Giấy phép của bên thứ ba](THIRD_PARTY_NOTICES.md) · [Đóng góp](CONTRIBUTING.md) · [Bảo mật](SECURITY.md)
