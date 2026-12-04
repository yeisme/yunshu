package desktop

import (
	"errors"
	"fmt"
)

// Pure-Go ISO/IEC 18004 QR Code (Model 2, Byte mode, ECC Level M, Versions 1..20)
// encoder with zero external dependencies and zero network calls.

type qrVersionSpec struct {
	version       int
	totalBytes    int
	dataBytes     int
	ecPerBlock    int
	g1Blocks      int
	g1DataBytes   int
	g2Blocks      int
	g2DataBytes   int
	remainderBits int
	alignCoords   []int
}

var qrVersionsM = []qrVersionSpec{
	{1, 26, 16, 10, 1, 16, 0, 0, 0, nil},
	{2, 44, 28, 16, 1, 28, 0, 0, 7, []int{6, 18}},
	{3, 70, 44, 26, 1, 44, 0, 0, 7, []int{6, 22}},
	{4, 100, 64, 18, 2, 32, 0, 0, 7, []int{6, 26}},
	{5, 134, 86, 24, 2, 43, 0, 0, 7, []int{6, 30}},
	{6, 172, 108, 16, 4, 27, 0, 0, 7, []int{6, 34}},
	{7, 196, 124, 18, 4, 31, 0, 0, 0, []int{6, 22, 38}},
	{8, 242, 154, 22, 2, 38, 2, 39, 0, []int{6, 24, 42}},
	{9, 292, 182, 22, 3, 36, 2, 37, 0, []int{6, 26, 46}},
	{10, 346, 216, 26, 4, 43, 1, 44, 0, []int{6, 28, 50}},
	{11, 404, 254, 30, 1, 50, 4, 51, 0, []int{6, 30, 54}},
	{12, 466, 290, 22, 6, 36, 2, 37, 0, []int{6, 32, 58}},
	{13, 532, 334, 22, 8, 37, 1, 38, 0, []int{6, 34, 62}},
	{14, 581, 365, 24, 4, 40, 5, 41, 3, []int{6, 26, 46, 66}},
	{15, 655, 415, 24, 5, 41, 5, 42, 3, []int{6, 26, 48, 70}},
	{16, 733, 453, 28, 7, 45, 3, 46, 3, []int{6, 26, 50, 74}},
	{17, 815, 507, 28, 10, 46, 1, 47, 3, []int{6, 30, 54, 78}},
	{18, 901, 563, 26, 9, 43, 4, 44, 3, []int{6, 30, 56, 82}},
	{19, 991, 627, 26, 3, 44, 11, 45, 3, []int{6, 30, 58, 86}},
	{20, 1085, 669, 26, 3, 41, 13, 42, 3, []int{6, 34, 62, 90}},
}

var (
	qrGFExp [512]byte
	qrGFLog [256]byte
)

func init() {
	x := 1
	for i := range 255 {
		qrGFExp[i] = byte(x)
		qrGFLog[x] = byte(i)
		x <<= 1
		if x&0x100 != 0 {
			x ^= 0x11d
		}
	}
	for i := 255; i < 512; i++ {
		qrGFExp[i] = qrGFExp[i-255]
	}
}

func qrGFMul(a, b byte) byte {
	if a == 0 || b == 0 {
		return 0
	}
	return qrGFExp[int(qrGFLog[a])+int(qrGFLog[b])]
}

func qrRSGeneratorPoly(degree int) []byte {
	gen := []byte{1}
	for i := range degree {
		next := make([]byte, len(gen)+1)
		factor := qrGFExp[i]
		for j, g := range gen {
			next[j] ^= g
			next[j+1] ^= qrGFMul(g, factor)
		}
		gen = next
	}
	return gen
}

func qrRSComputeECC(data []byte, ecLen int) []byte {
	gen := qrRSGeneratorPoly(ecLen)
	rem := make([]byte, ecLen)
	for _, b := range data {
		factor := b ^ rem[0]
		copy(rem, rem[1:])
		rem[ecLen-1] = 0
		for i := range ecLen {
			rem[i] ^= qrGFMul(gen[i+1], factor)
		}
	}
	return rem
}

type qrBitBuffer struct {
	bytes []byte
	bits  int
}

func (bb *qrBitBuffer) appendBits(val uint32, count int) {
	for i := count - 1; i >= 0; i-- {
		bit := (val >> i) & 1
		byteIdx := bb.bits / 8
		if byteIdx >= len(bb.bytes) {
			bb.bytes = append(bb.bytes, 0)
		}
		if bit != 0 {
			bb.bytes[byteIdx] |= 1 << (7 - (bb.bits % 8))
		}
		bb.bits++
	}
}

func encodeQRByteMatrix(payload []byte) ([][]bool, error) {
	if len(payload) == 0 {
		return nil, errors.New("qr payload must not be empty")
	}
	spec, err := selectQRVersionM(len(payload))
	if err != nil {
		return nil, err
	}
	codewords := buildQRDataCodewords(payload, spec)
	stream := interleaveQRBlocks(codewords, spec)

	size := 4*spec.version + 17
	modules, isFunc := initQRFunctionMatrix(spec, size)
	placeQRDataBits(modules, isFunc, stream, size)

	bestMask := 0
	bestPenalty := -1
	var bestMatrix [][]bool
	for mask := range 8 {
		cand := cloneQRMatrix(modules)
		applyQRMask(cand, isFunc, size, mask)
		writeQRFormatBits(cand, size, mask)
		if spec.version >= 7 {
			writeQRVersionBits(cand, size, spec.version)
		}
		p := scoreQRPenalty(cand, size)
		if bestPenalty < 0 || p < bestPenalty {
			bestPenalty = p
			bestMask = mask
			bestMatrix = cand
		}
	}
	_ = bestMask
	return bestMatrix, nil
}

func selectQRVersionM(byteLen int) (qrVersionSpec, error) {
	for _, spec := range qrVersionsM {
		countBits := 8
		if spec.version >= 10 {
			countBits = 16
		}
		neededBits := 4 + countBits + byteLen*8
		if neededBits <= spec.dataBytes*8 {
			return spec, nil
		}
	}
	return qrVersionSpec{}, fmt.Errorf("qr payload length %d exceeds max capacity (%d bytes)", byteLen, qrVersionsM[len(qrVersionsM)-1].dataBytes-3)
}

func buildQRDataCodewords(payload []byte, spec qrVersionSpec) []byte {
	var bb qrBitBuffer
	bb.appendBits(0b0100, 4) // Byte mode indicator.
	countBits := 8
	if spec.version >= 10 {
		countBits = 16
	}
	bb.appendBits(uint32(len(payload)), countBits)
	for _, b := range payload {
		bb.appendBits(uint32(b), 8)
	}
	capBits := spec.dataBytes * 8
	term := capBits - bb.bits
	if term > 4 {
		term = 4
	}
	if term > 0 {
		bb.appendBits(0, term)
	}
	if rem := bb.bits % 8; rem != 0 {
		bb.appendBits(0, 8-rem)
	}
	padBytes := [2]byte{0xEC, 0x11}
	for i := 0; len(bb.bytes) < spec.dataBytes; i++ {
		bb.bytes = append(bb.bytes, padBytes[i%2])
	}
	return bb.bytes[:spec.dataBytes]
}

func interleaveQRBlocks(data []byte, spec qrVersionSpec) []bool {
	totalBlocks := spec.g1Blocks + spec.g2Blocks
	dataBlocks := make([][]byte, totalBlocks)
	ecBlocks := make([][]byte, totalBlocks)

	offset := 0
	maxDataLen := spec.g1DataBytes
	for i := range spec.g1Blocks {
		blk := data[offset : offset+spec.g1DataBytes]
		dataBlocks[i] = blk
		ecBlocks[i] = qrRSComputeECC(blk, spec.ecPerBlock)
		offset += spec.g1DataBytes
	}
	for i := range spec.g2Blocks {
		idx := spec.g1Blocks + i
		blk := data[offset : offset+spec.g2DataBytes]
		dataBlocks[idx] = blk
		ecBlocks[idx] = qrRSComputeECC(blk, spec.ecPerBlock)
		offset += spec.g2DataBytes
		if spec.g2DataBytes > maxDataLen {
			maxDataLen = spec.g2DataBytes
		}
	}

	bits := make([]bool, 0, spec.totalBytes*8+spec.remainderBits)
	appendByte := func(b byte) {
		for bit := 7; bit >= 0; bit-- {
			bits = append(bits, ((b>>bit)&1) != 0)
		}
	}
	for col := range maxDataLen {
		for _, blk := range dataBlocks {
			if col < len(blk) {
				appendByte(blk[col])
			}
		}
	}
	for col := range spec.ecPerBlock {
		for _, ec := range ecBlocks {
			appendByte(ec[col])
		}
	}
	for range spec.remainderBits {
		bits = append(bits, false)
	}
	return bits
}

func initQRFunctionMatrix(spec qrVersionSpec, size int) (modules, isFunc [][]bool) {
	modules = make([][]bool, size)
	isFunc = make([][]bool, size)
	for r := range size {
		modules[r] = make([]bool, size)
		isFunc[r] = make([]bool, size)
	}

	setFunc := func(r, c int, dark bool) {
		if r >= 0 && r < size && c >= 0 && c < size {
			modules[r][c] = dark
			isFunc[r][c] = true
		}
	}

	// 3 Finder patterns + 1-module white separators.
	drawFinder := func(topRow, leftCol int) {
		for dr := -1; dr <= 7; dr++ {
			for dc := -1; dc <= 7; dc++ {
				r, c := topRow+dr, leftCol+dc
				if r < 0 || r >= size || c < 0 || c >= size {
					continue
				}
				dark := false
				if dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 {
					if dr == 0 || dr == 6 || dc == 0 || dc == 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4) {
						dark = true
					}
				}
				setFunc(r, c, dark)
			}
		}
	}
	drawFinder(0, 0)
	drawFinder(0, size-7)
	drawFinder(size-7, 0)

	// Timing patterns on row 6 and col 6.
	for i := 8; i <= size-9; i++ {
		dark := i%2 == 0
		setFunc(6, i, dark)
		setFunc(i, 6, dark)
	}

	// Alignment patterns (5x5), skipping the 3 corners occupied by finders.
	coords := spec.alignCoords
	if len(coords) > 0 {
		last := coords[len(coords)-1]
		for _, cr := range coords {
			for _, cc := range coords {
				if (cr == 6 && cc == 6) || (cr == 6 && cc == last) || (cr == last && cc == 6) {
					continue
				}
				for dr := -2; dr <= 2; dr++ {
					for dc := -2; dc <= 2; dc++ {
						dark := dr == -2 || dr == 2 || dc == -2 || dc == 2 || (dr == 0 && dc == 0)
						setFunc(cr+dr, cc+dc, dark)
					}
				}
			}
		}
	}

	// Mandatory dark module at (4*version + 9, 8).
	setFunc(size-8, 8, true)

	// Reserve format info strips.
	for i := range 9 {
		if i != 6 {
			isFunc[8][i] = true
			isFunc[i][8] = true
		}
	}
	for i := range 8 {
		isFunc[8][size-1-i] = true
	}
	for i := range 7 {
		isFunc[size-1-i][8] = true
	}

	// Reserve version info blocks for version >= 7.
	if spec.version >= 7 {
		for r := range 6 {
			for dc := range 3 {
				isFunc[r][size-11+dc] = true
				isFunc[size-11+dc][r] = true
			}
		}
	}

	return modules, isFunc
}

func placeQRDataBits(modules, isFunc [][]bool, bits []bool, size int) {
	bitIdx := 0
	up := true
	for col := size - 1; col >= 1; col -= 2 {
		if col == 6 {
			col = 5
		}
		for i := range size {
			r := i
			if up {
				r = size - 1 - i
			}
			for dx := range 2 {
				c := col - dx
				if isFunc[r][c] {
					continue
				}
				if bitIdx < len(bits) {
					modules[r][c] = bits[bitIdx]
					bitIdx++
				}
			}
		}
		up = !up
	}
}

func qrMaskPredicate(mask, r, c int) bool {
	switch mask {
	case 0:
		return (r+c)%2 == 0
	case 1:
		return r%2 == 0
	case 2:
		return c%3 == 0
	case 3:
		return (r+c)%3 == 0
	case 4:
		return (r/2+c/3)%2 == 0
	case 5:
		return (r*c)%2+(r*c)%3 == 0
	case 6:
		return ((r*c)%2+(r*c)%3)%2 == 0
	case 7:
		return ((r+c)%2+(r*c)%3)%2 == 0
	default:
		return false
	}
}

func applyQRMask(modules, isFunc [][]bool, size, mask int) {
	for r := range size {
		for c := range size {
			if !isFunc[r][c] && qrMaskPredicate(mask, r, c) {
				modules[r][c] = !modules[r][c]
			}
		}
	}
}

func writeQRFormatBits(modules [][]bool, size, mask int) {
	// ECC Level M indicator = 00; data = (00 << 3) | mask.
	data := mask
	rem := data << 10
	for i := 14; i >= 10; i-- {
		if (rem & (1 << i)) != 0 {
			rem ^= 0x537 << (i - 10)
		}
	}
	bits := ((data << 10) | rem) ^ 0x5412

	// Copy 1: around top-left finder.
	for i := 0; i <= 5; i++ {
		modules[8][i] = ((bits >> (14 - i)) & 1) != 0
	}
	modules[8][7] = ((bits >> 8) & 1) != 0
	modules[8][8] = ((bits >> 7) & 1) != 0
	modules[7][8] = ((bits >> 6) & 1) != 0
	for i := 9; i <= 14; i++ {
		modules[14-i][8] = ((bits >> (14 - i)) & 1) != 0
	}

	// Copy 2: bottom-left + top-right.
	for i := range 7 {
		modules[size-1-i][8] = ((bits >> (14 - i)) & 1) != 0
	}
	for i := 7; i <= 14; i++ {
		modules[8][size-15+i] = ((bits >> (14 - i)) & 1) != 0
	}
}

func writeQRVersionBits(modules [][]bool, size, version int) {
	rem := version << 12
	for i := 17; i >= 12; i-- {
		if (rem & (1 << i)) != 0 {
			rem ^= 0x1f25 << (i - 12)
		}
	}
	bits := (version << 12) | rem
	for i := range 18 {
		dark := ((bits >> i) & 1) != 0
		r := i / 3
		c := size - 11 + (i % 3)
		modules[r][c] = dark
		modules[c][r] = dark
	}
}

func cloneQRMatrix(src [][]bool) [][]bool {
	out := make([][]bool, len(src))
	for i := range src {
		out[i] = make([]bool, len(src[i]))
		copy(out[i], src[i])
	}
	return out
}

func scoreQRPenalty(m [][]bool, size int) int {
	penalty := 0

	// Rule 1 & Rule 3 across rows and columns.
	scoreLine := func(get func(i int) bool) {
		runColor := false
		runLen := 0
		for i := range size {
			cur := get(i)
			if i == 0 || cur != runColor {
				if runLen >= 5 {
					penalty += 3 + (runLen - 5)
				}
				runColor = cur
				runLen = 1
			} else {
				runLen++
			}
		}
		if runLen >= 5 {
			penalty += 3 + (runLen - 5)
		}

		// Rule 3: 1:1:3:1:1 finder-like pattern with 4 light modules before or after.
		for i := 0; i <= size-11; i++ {
			// Pattern A: dark, light, dark, dark, dark, light, dark, light, light, light, light
			if get(i) && !get(i+1) && get(i+2) && get(i+3) && get(i+4) && !get(i+5) && get(i+6) &&
				!get(i+7) && !get(i+8) && !get(i+9) && !get(i+10) {
				penalty += 40
			}
			// Pattern B: light, light, light, light, dark, light, dark, dark, dark, light, dark
			if !get(i) && !get(i+1) && !get(i+2) && !get(i+3) &&
				get(i+4) && !get(i+5) && get(i+6) && get(i+7) && get(i+8) && !get(i+9) && get(i+10) {
				penalty += 40
			}
		}
	}

	for r := range size {
		scoreLine(func(c int) bool { return m[r][c] })
	}
	for c := range size {
		scoreLine(func(r int) bool { return m[r][c] })
	}

	// Rule 2: 2x2 same-color blocks.
	for r := range size - 1 {
		for c := range size - 1 {
			v := m[r][c]
			if m[r][c+1] == v && m[r+1][c] == v && m[r+1][c+1] == v {
				penalty += 3
			}
		}
	}

	// Rule 4: dark module percentage deviation from 50%.
	darkCount := 0
	for r := range size {
		for c := range size {
			if m[r][c] {
				darkCount++
			}
		}
	}
	total := size * size
	// abs(darkCount*20 - total*10) / total * 10 == integer steps of 5%.
	k := (absInt(darkCount*20-total*10) / total)
	penalty += k * 10
	return penalty
}

func absInt(v int) int {
	if v < 0 {
		return -v
	}
	return v
}
