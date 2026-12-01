//go:build !darwin

package store

import "fmt"

func transcodeHEICToJPEG(_ []byte) ([]byte, error) {
	return nil, fmt.Errorf("%w: 当前平台暂不支持 HEIC/HEIF 自动转码，请先转为 JPEG/PNG/WebP 后上传", ErrAttachmentInvalid)
}
