//go:build !darwin

package render

import "context"

func rasterizeSVGToPNG(_ context.Context, _ []byte, _, _ int) ([]byte, error) {
	return nil, ErrPNGRasterUnavailable
}
