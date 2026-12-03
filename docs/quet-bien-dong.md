# Quét biến động

Dùng màn hình này để tìm hợp đồng OKX USDT-SWAP có nhiều nhịp giá đạt ngưỡng trong khoảng thời gian vừa qua. Hai cặp có cùng biên độ cao–thấp vẫn có thể có thứ hạng khác nhau vì số lần giá di chuyển đủ bước khác nhau.

## Bắt đầu và dừng

1. Mở [Quét biến động](https://timtini.github.io/OKX-DCA/#volatility). Nhập **Bước %** từ 0 đến 100 và **Cửa sổ** từ 1 đến 3.600 giây.
2. Bấm **Bắt đầu quét**. Trình duyệt lấy danh sách hợp đồng đang giao dịch, tải nến 1 giây để có giá ban đầu và nhận giá mới qua WebSocket công khai của OKX. Với cửa sổ 600 giây, lịch sử ban đầu có tối đa 300 nến. Phần thời gian còn thiếu cần tích lũy trong lúc quét.
3. Đọc trạng thái kết nối, tiến độ tải nến và bảng kết quả. Một cặp có thể xuất hiện ngay khi phát sinh nhịp đầu tiên. Bảng trống có thể do chưa nhận giá hoặc đã có giá nhưng chưa đạt ngưỡng. Dòng trạng thái phân biệt hai trường hợp.
4. Bấm **Dừng quét**, chuyển sang công cụ khác hoặc đóng tab để kết thúc. Lần chạy mới bắt đầu lại việc theo dõi. Trình duyệt lưu bước giá và thời gian đã nhập khi có quyền lưu cục bộ.

## Cách đếm một nhịp

Với bước lớn hơn 0, giá đầu tiên là mốc. Mỗi lần giá cách mốc ít nhất bước đã nhập theo một trong hai hướng, công cụ cộng một nhịp và lấy giá vừa đạt làm mốc mới. Mỗi mẫu giá tạo tối đa một nhịp.

Ví dụ với bước **1%**, chuỗi **100 → 100,5 → 101 → 102,01** cho **hai nhịp**. Giá 100,5 chưa đủ bước. Giá 101 đạt bước thứ nhất, rồi 102,01 cao hơn mốc mới đúng 1%. Cả hai nhịp đều đi lên. Vì vậy hai nhịp chưa chứng minh đã có một vòng mua và bán. Với bước bằng 0, công cụ đếm mỗi lần giá thay đổi, bỏ qua các giá liên tiếp bằng nhau.

## Đọc bảng

| Cột | Ý nghĩa |
| --- | --- |
| **#** | Thứ hạng theo số nhịp giảm dần. Nếu bằng nhau, ưu tiên cặp đã quan sát đủ thời gian, sau đó xếp theo tên cặp. Hiện tối đa 50 dòng. |
| **Coin** | Mã hợp đồng USDT-SWAP. |
| **Giá** | Giá gần nhất của cặp trong các mẫu hiện có. |
| **Nhịp ±%** | Số nhịp đạt ngưỡng trong cửa sổ trượt. Khi mẫu cũ hết hạn, số nhịp có thể giảm. |
| **Cửa sổ** | Ví dụ **12/300s** nghĩa là mẫu đầu và cuối cách nhau 12 giây. **Quan sát đủ · mẫu 295/300s** nghĩa là đã theo dõi đủ thời gian nhưng các mẫu còn trong cửa sổ chỉ trải dài 295 giây. **Đủ** nghĩa là cả thời gian quan sát và khoảng cách giữa hai đầu dữ liệu đạt yêu cầu. Nhãn này không kiểm đếm từng giây ở giữa. |

Công cụ cần ít nhất hai mẫu để đánh dấu đủ thời gian. Với nến 1 giây, 300 nến liên tiếp có hai đầu cách nhau 299 giây nên được tính đủ cho 300 giây. Giá nhận trực tiếp qua WebSocket không có phần bù này. Khi nến và ticker cùng dấu thời gian, công cụ ưu tiên ticker.

## Khi mạng gián đoạn

Trình duyệt thử tải nến tối đa bốn lần cho mỗi cặp khi gặp lỗi tạm thời. Nếu vẫn lỗi, công cụ bỏ qua phần lịch sử của cặp đó và tiếp tục nhận ticker. Khi WebSocket mất kết nối, công cụ xóa mẫu của phiên bị ngắt rồi thử kết nối lại. Số nhịp và mức độ phủ cần thời gian để hình thành lại.

Bảng xếp hạng dựa trên các giá quan sát được. Nó không tính phí, chênh lệch mua–bán, khả năng khớp lệnh hay lãi/lỗ. Sàn có thể giới hạn tần suất yêu cầu và trình duyệt có thể tạm ngừng một tab chạy nền.

Từ thư mục gốc của repo, chạy kiểm tra phần đếm nhịp, xếp hạng, cửa sổ và kết nối bằng lệnh sau.

```sh
node --test tests/test_volatility_scanner.cjs
```
