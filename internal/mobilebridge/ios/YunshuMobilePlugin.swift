import AVFoundation
import UIKit
import WidgetKit

/// Native iOS plugin registered by MyGo (`mygo-plugin.json` id: "yunshu_mobile").
/// Provides camera QR code scanning (AVCaptureSession) and atomic App Group widget snapshot publishing.
final class YunshuMobilePlugin: NSObject, MyGoPlugin {
    private var activeScanner: YunshuQRScannerViewController?

    func call(_ method: String, _ args: [String: Any], _ reply: @escaping PluginReply) {
        switch method {
        case "scanQRCode":
            scanQRCode(reply: reply)
        case "writeWidgetSnapshot":
            writeWidgetSnapshot(args: args, reply: reply)
        default:
            reply(.failure(PluginFailure("NoMethod", "unsupported method: \(method)")))
        }
    }

    // MARK: - QR Code Scanner

    private func scanQRCode(reply: @escaping PluginReply) {
        let status = AVCaptureDevice.authorizationStatus(for: .video)
        switch status {
        case .authorized:
            presentScanner(reply: reply)
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                DispatchQueue.main.async {
                    if granted {
                        self?.presentScanner(reply: reply)
                    } else {
                        reply(.failure(PluginFailure("CameraDenied", "相机权限被拒绝，请在系统设置中允许云枢访问相机")))
                    }
                }
            }
        case .denied, .restricted:
            reply(.failure(PluginFailure("CameraDenied", "未授予相机权限，请前往系统设置开启")))
        @unknown default:
            reply(.failure(PluginFailure("CameraUnavailable", "无法检查相机权限状态")))
        }
    }

    private func presentScanner(reply: @escaping PluginReply) {
        guard AVCaptureDevice.default(for: .video) != nil else {
            reply(.failure(PluginFailure("NoCamera", "当前设备没有可用摄像头")))
            return
        }
        var replied = false
        let finish: (Result<[String: Any]?, PluginFailure>) -> Void = { [weak self] result in
            guard !replied else { return }
            replied = true
            self?.activeScanner = nil
            reply(result)
        }

        let scanner = YunshuQRScannerViewController(
            onScan: { rawText in
                finish(.success([
                    "raw_text": rawText,
                    "format": "qr",
                    "cancelled": false
                ]))
            },
            onCancel: {
                finish(.success([
                    "raw_text": "",
                    "format": "qr",
                    "cancelled": true
                ]))
            },
            onError: { code, message in
                finish(.failure(PluginFailure(code, message)))
            }
        )
        scanner.modalPresentationStyle = .fullScreen
        activeScanner = scanner
        PluginHost.present(scanner)
    }

    // MARK: - Shared App Group Widget Snapshot

    private func writeWidgetSnapshot(args: [String: Any], reply: @escaping PluginReply) {
        guard let jsonString = args["json"] as? String,
              let data = jsonString.data(using: .utf8) else {
            reply(.failure(PluginFailure("InvalidArgument", "missing json payload")))
            return
        }

        let requestedGroup = (args["app_group_id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let bundleID = Bundle.main.bundleIdentifier ?? "app.yunshu.mobile"
        let groupID = (requestedGroup?.isEmpty == false) ? requestedGroup! : "group.\(bundleID)"

        guard let containerURL = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: groupID) else {
            reply(.failure(PluginFailure("AppGroupUnavailable", "App Group container unavailable: \(groupID)")))
            return
        }

        let targetURL = containerURL.appendingPathComponent("widget_snapshot.json")
        do {
            try data.write(to: targetURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            WidgetCenter.shared.reloadAllTimelines()
            reply(.success([
                "written_path": targetURL.path,
                "reloaded_widgets": true,
                "mode": "ios_app_group"
            ]))
        } catch {
            reply(.failure(PluginFailure("WriteFailed", error.localizedDescription)))
        }
    }
}

/// Full-screen AVCaptureSession QR scanner sheet with frosted Spatial Calm HUD, torch toggle, and cancel button.
private final class YunshuQRScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    private let session = AVCaptureSession()
    private let sessionQueue = DispatchQueue(label: "app.yunshu.qrscanner.session")
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var captureDevice: AVCaptureDevice?
    private var torchEnabled = false
    private var didEmitResult = false

    private let onScan: (String) -> Void
    private let onCancel: () -> Void
    private let onError: (String, String) -> Void

    private lazy var torchButton: UIButton = {
        let btn = UIButton(type: .system)
        btn.setImage(UIImage(systemName: "flashlight.off.fill"), for: .normal)
        btn.tintColor = .white
        btn.backgroundColor = UIColor.black.withAlphaComponent(0.45)
        btn.layer.cornerRadius = 22
        btn.translatesAutoresizingMaskIntoConstraints = false
        btn.addTarget(self, action: #selector(toggleTorch), for: .touchUpInside)
        return btn
    }()

    private lazy var cancelButton: UIButton = {
        let btn = UIButton(type: .system)
        btn.setTitle("取消", for: .normal)
        btn.titleLabel?.font = .systemFont(ofSize: 16, weight: .semibold)
        btn.setTitleColor(.white, for: .normal)
        btn.backgroundColor = UIColor.black.withAlphaComponent(0.45)
        btn.layer.cornerRadius = 20
        btn.contentEdgeInsets = UIEdgeInsets(top: 10, left: 18, bottom: 10, right: 18)
        btn.translatesAutoresizingMaskIntoConstraints = false
        btn.addTarget(self, action: #selector(handleCancel), for: .touchUpInside)
        return btn
    }()

    private lazy var hintLabel: UILabel = {
        let lbl = UILabel()
        lbl.text = "对准桌面端云枢同步配对二维码"
        lbl.textColor = .white
        lbl.font = .systemFont(ofSize: 14, weight: .medium)
        lbl.textAlignment = .center
        lbl.translatesAutoresizingMaskIntoConstraints = false
        return lbl
    }()

    init(
        onScan: @escaping (String) -> Void,
        onCancel: @escaping () -> Void,
        onError: @escaping (String, String) -> Void
    ) {
        self.onScan = onScan
        self.onCancel = onCancel
        self.onError = onError
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        setupCaptureSession()
        setupOverlayUI()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        sessionQueue.async { [weak self] in
            if let s = self?.session, !s.isRunning {
                s.startRunning()
            }
        }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        setTorch(enabled: false)
        sessionQueue.async { [weak self] in
            if let s = self?.session, s.isRunning {
                s.stopRunning()
            }
        }
    }

    private func setupCaptureSession() {
        guard let device = AVCaptureDevice.default(for: .video) else {
            onError("NoCamera", "无法打开摄像头")
            return
        }
        captureDevice = device
        do {
            let input = try AVCaptureDeviceInput(device: device)
            guard session.canAddInput(input) else {
                onError("CaptureError", "无法配置摄像头输入")
                return
            }
            session.addInput(input)

            let output = AVCaptureMetadataOutput()
            guard session.canAddOutput(output) else {
                onError("CaptureError", "无法配置二维码识别输出")
                return
            }
            session.addOutput(output)
            output.setMetadataObjectsDelegate(self, queue: DispatchQueue.main)
            output.metadataObjectTypes = [.qr]

            let layer = AVCaptureVideoPreviewLayer(session: session)
            layer.videoGravity = .resizeAspectFill
            layer.frame = view.bounds
            view.layer.addSublayer(layer)
            previewLayer = layer
        } catch {
            onError("CaptureError", error.localizedDescription)
        }
    }

    private func setupOverlayUI() {
        let reticle = UIView()
        reticle.backgroundColor = .clear
        reticle.layer.borderColor = UIColor.white.withAlphaComponent(0.85).cgColor
        reticle.layer.borderWidth = 2
        reticle.layer.cornerRadius = 20
        reticle.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(reticle)

        view.addSubview(hintLabel)
        view.addSubview(cancelButton)
        view.addSubview(torchButton)

        NSLayoutConstraint.activate([
            reticle.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            reticle.centerYAnchor.constraint(equalTo: view.centerYAnchor, constant: -24),
            reticle.widthAnchor.constraint(equalToConstant: 248),
            reticle.heightAnchor.constraint(equalToConstant: 248),

            hintLabel.topAnchor.constraint(equalTo: reticle.bottomAnchor, constant: 20),
            hintLabel.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24),
            hintLabel.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24),

            cancelButton.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 16),
            cancelButton.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 16),

            torchButton.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 16),
            torchButton.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -16),
            torchButton.widthAnchor.constraint(equalToConstant: 44),
            torchButton.heightAnchor.constraint(equalToConstant: 44)
        ])
    }

    @objc private func toggleTorch() {
        setTorch(enabled: !torchEnabled)
    }

    private func setTorch(enabled: Bool) {
        guard let device = captureDevice, device.hasTorch else { return }
        do {
            try device.lockForConfiguration()
            device.torchMode = enabled ? .on : .off
            device.unlockForConfiguration()
            torchEnabled = enabled
            let icon = enabled ? "flashlight.on.fill" : "flashlight.off.fill"
            torchButton.setImage(UIImage(systemName: icon), for: .normal)
        } catch {
            // Ignore transient torch lock errors.
        }
    }

    @objc private func handleCancel() {
        guard !didEmitResult else { return }
        didEmitResult = true
        dismiss(animated: true) { [onCancel] in
            onCancel()
        }
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard !didEmitResult,
              let readable = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
              readable.type == .qr,
              let value = readable.stringValue,
              !value.isEmpty else {
            return
        }
        didEmitResult = true
        let feedback = UINotificationFeedbackGenerator()
        feedback.notificationOccurred(.success)
        sessionQueue.async { [weak self] in
            self?.session.stopRunning()
        }
        dismiss(animated: true) { [onScan] in
            onScan(value)
        }
    }
}
