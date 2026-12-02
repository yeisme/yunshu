//go:build !darwin

package importsvc

func unsupportedVisionResult() ReceiptOCRResult {
	return ReceiptOCRResult{
		Supported: false,
		Engine:    "unsupported",
		Lines:     []string{},
		Warnings:  []string{"当前系统暂不支持本地苹果 Vision OCR，仅 macOS 桌面端可用"},
	}
}

// RecognizeReceiptBase64 returns an explicit unsupported response on non-macOS platforms.
func (i *Importer) RecognizeReceiptBase64(dataURLOrBase64 string) (ReceiptOCRResult, error) {
	return unsupportedVisionResult(), nil
}

// RecognizeReceiptFile returns an explicit unsupported response on non-macOS platforms.
func (i *Importer) RecognizeReceiptFile(path string) (ReceiptOCRResult, error) {
	return unsupportedVisionResult(), nil
}
