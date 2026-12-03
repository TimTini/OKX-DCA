# OKX DCA Toolkit

[Chạy công cụ trên GitHub Pages](https://timtini.github.io/OKX-DCA/)

Công cụ tiếng Việt để mô phỏng DCA, so sánh biên lưới và theo dõi biến động các hợp đồng USDT-SWAP. Trình duyệt tải dữ liệu công khai trực tiếp từ OKX. Không cần tài khoản, API key hoặc máy chủ ứng dụng.

[Hướng dẫn từng chức năng và cách đọc kết quả](docs/chuc-nang.md)

| Công cụ | Dữ liệu và cách sử dụng |
| --- | --- |
| [DCA](https://timtini.github.io/OKX-DCA/#dca) | Chọn cặp, khung nến, số ngày và hướng Long/Short. Bấm **Kiểm tra lịch sử** để xem các chu kỳ và bảng lệnh minh họa theo giá mới nhất. |
| [Biên lưới](https://timtini.github.io/OKX-DCA/#grid-margin) | Chọn cặp, bấm **Phân tích biên lưới** rồi so sánh kết quả 7, 30 và 90 ngày. |
| [Quét biến động](https://timtini.github.io/OKX-DCA/#volatility) | Đặt bước giá và cửa sổ thời gian. Scanner chạy khi tab còn mở và nhận ticker qua WebSocket công khai. |
| [Demo biểu đồ](https://timtini.github.io/OKX-DCA/demo.html) | Xem các cách hiển thị chu kỳ với dữ liệu mẫu cố định. |

Backtest DCA trong giao diện dùng phí và trượt giá bằng 0, đóng vị thế còn mở ở cuối kỳ. Dữ liệu OHLC không thể xác định chính xác thứ tự mọi giao dịch trong một nến. Kết quả phụ thuộc các giả định mô phỏng. Bảng mức DCA là bản xem trước cho một lệnh mới.

Tùy chọn biểu mẫu được lưu trong trình duyệt. Dữ liệu thị trường cần kết nối đến REST và WebSocket của OKX. Đóng tab sẽ dừng quét. Bản web không cung cấp cache SQLite dùng chung, API Python hoặc dịch vụ chạy nền.

## Chạy trên máy cá nhân

Từ thư mục chứa file index.html, dùng một máy chủ file tĩnh để mở cùng một origin cho HTML, JavaScript và font.

```sh
python3 -m http.server 8000 --bind 127.0.0.1
```

Mở http://127.0.0.1:8000/. Khi triển khai trên Pages, chọn nhánh main và thư mục gốc. Các tài nguyên dùng đường dẫn tương đối.

## Thư viện

Biểu đồ giá sử dụng TradingView Lightweight Charts™. Giấy phép và thông báo bản quyền nằm trong thư mục vendor. Font Space Grotesk và JetBrains Mono cùng giấy phép OFL nằm trong thư mục fonts.

## Kiểm tra

Chạy các bài kiểm tra trực tiếp bằng Node.js từ thư mục gốc.

```sh
node --test tests/test_browser_engine.cjs tests/test_grid_margin_ui.cjs tests/test_volatility_scanner.cjs tests/test_demo.cjs
```
