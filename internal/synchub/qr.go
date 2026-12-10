package synchub

import (
	"fmt"
	"math/bits"
	"strings"
)

// qrSpecM defines ISO/IEC 18004 ECC Level M parameters for Versions 1..20.
type qrSpecM struct {
	version       int
	totalCW       int
	ecPerBlock    int
	g1Blocks      int
	g1DataCW      int
	g2Blocks      int
	g2DataCW      int
	alignCenters  []int
	remainderBits int
}

var qrSpecsM = []qrSpecM{
	{}, // 1-indexed
	{1, 26, 10, 1, 16, 0, 0, nil, 0},
	{2, 44, 16, 1, 28, 0, 0, []int{6, 18}, 7},
	{3, 70, 26, 1, 44, 0, 0, []int{6, 22}, 7},
	{4, 100, 18, 2, 32, 0, 0, []int{6, 26}, 7},
	{5, 134, 24, 2, 43, 0, 0, []int{6, 30}, 7},
	{6, 172, 16, 4, 27, 0, 0, []int{6, 34}, 7},
	{7, 196, 18, 4, 31, 0, 0, []int{6, 22, 38}, 0},
	{8, 242, 22, 2, 38, 2, 39, []int{6, 24, 42}, 0},
	{9, 292, 22, 3, 36, 2, 37, []int{6, 26, 46}, 0},
	{10, 346, 26, 4, 43, 1, 44, []int{6, 28, 50}, 0},
	{11, 404, 30, 1, 50, 4, 51, []int{6, 30, 54}, 0},
	{12, 466, 22, 6, 36, 2, 37, []int{6, 32, 58}, 0},
	{13, 532, 22, 8, 37, 1, 38, []int{6, 34, 62}, 0},
	{14, 581, 24, 4, 40, 5, 41, []int{6, 26, 46, 66}, 3},
	{15, 655, 24, 5, 41, 5, 42, []int{6, 26, 48, 70}, 3},
	{16, 733, 28, 7, 45, 3, 46, []int{6, 26, 50, 74}, 3},
	{17, 815, 28, 10, 46, 1, 47, []int{6, 30, 54, 78}, 3},
	{18, 901, 26, 9, 43, 4, 44, []int{6, 30, 56, 82}, 3},
	{19, 991, 26, 3, 44, 11, 45, []int{6, 30, 58, 86}, 3},
	{20, 1085, 26, 3, 41, 13, 42, []int{6, 34, 62, 90}, 3},
}

func (s qrSpecM) totalDataCW() int {
	return s.g1Blocks*s.g1DataCW + s.g2Blocks*s.g2DataCW
}

// EncodeQRMatrix encodes UTF-8 content into a square QR code boolean matrix (true = dark module)
// using ISO/IEC 18004 Byte mode with ECC Level M (Versions 1..20).
func EncodeQRMatrix(content string) ([][]bool, error) {
	data := []byte(content)
	if len(data) == 0 {
		return nil, fmt.Errorf("%w: QR content cannot be empty", ErrInvalidArgument)
	}

	var spec qrSpecM
	found := false
	for v := 1; v < len(qrSpecsM); v++ {
		cand := qrSpecsM[v]
		countBits := 8
		if v >= 10 {
			countBits = 16
		}
		headerBits := 4 + countBits
		neededBits := headerBits + len(data)*8
		if neededBits <= cand.totalDataCW()*8 {
			spec = cand
			found = true
			break
		}
	}
	if !found {
		return nil, fmt.Errorf("%w: QR content too large (%d bytes)", ErrInvalidArgument, len(data))
	}

	codewords := buildDataCodewords(data, spec)
	finalBits := interleaveAndAddECC(codewords, spec)

	size := 17 + 4*spec.version
	grid := make([][]bool, size)
	isFunc := make([][]bool, size)
	for i := range grid {
		grid[i] = make([]bool, size)
		isFunc[i] = make([]bool, size)
	}

	placeFunctionPatterns(grid, isFunc, spec)
	placeDataBits(grid, isFunc, finalBits)

	bestMask := 0
	bestPenalty := -1
	for mask := 0; mask < 8; mask++ {
		candGrid := cloneBoolGrid(grid)
		applyMask(candGrid, isFunc, mask)
		drawFormatBits(candGrid, mask)
		if spec.version >= 7 {
			drawVersionBits(candGrid, spec.version)
		}
		p := computePenalty(candGrid)
		if bestPenalty < 0 || p < bestPenalty {
			bestPenalty = p
			bestMask = mask
		}
	}

	applyMask(grid, isFunc, bestMask)
	drawFormatBits(grid, bestMask)
	if spec.version >= 7 {
		drawVersionBits(grid, spec.version)
	}
	return grid, nil
}

// RenderQRSVG renders content as a self-contained crisp vector SVG QR code with a 4-module quiet zone.
func RenderQRSVG(content string) (string, error) {
	matrix, err := EncodeQRMatrix(content)
	if err != nil {
		return "", err
	}
	n := len(matrix)
	border := 4
	dim := n + 2*border

	var path strings.Builder
	for y := 0; y < n; y++ {
		for x := 0; x < n; x++ {
			if matrix[y][x] {
				fmt.Fprintf(&path, "M%d,%dh1v1h-1z", x+border, y+border)
			}
		}
	}

	return fmt.Sprintf(
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" shape-rendering="crispEdges"><rect width="100%%" height="100%%" fill="#ffffff"/><path d="%s" fill="#000000"/></svg>`,
		dim, dim, path.String(),
	), nil
}

// RenderQRASCII renders content as a compact UTF-8 half-block terminal QR code with a 2-module quiet zone.
func RenderQRASCII(content string) (string, error) {
	matrix, err := EncodeQRMatrix(content)
	if err != nil {
		return "", err
	}
	n := len(matrix)
	border := 2
	dim := n + 2*border

	at := func(r, c int) bool {
		mr := r - border
		mc := c - border
		if mr < 0 || mr >= n || mc < 0 || mc >= n {
			return false
		}
		return matrix[mr][mc]
	}

	var out strings.Builder
	for r := 0; r < dim; r += 2 {
		for c := 0; c < dim; c++ {
			top := at(r, c)
			bot := false
			if r+1 < dim {
				bot = at(r+1, c)
			}
			switch {
			case top && bot:
				out.WriteRune('█')
			case top && !bot:
				out.WriteRune('▀')
			case !top && bot:
				out.WriteRune('▄')
			default:
				out.WriteRune(' ')
			}
		}
		out.WriteByte('\n')
	}
	return out.String(), nil
}

type bitStream struct {
	bits []bool
}

func (b *bitStream) appendBits(val uint32, count int) {
	for i := count - 1; i >= 0; i-- {
		b.bits = append(b.bits, ((val>>i)&1) != 0)
	}
}

func buildDataCodewords(data []byte, spec qrSpecM) []byte {
	var bs bitStream
	// Mode indicator for Byte = 0100
	bs.appendBits(0b0100, 4)
	countBits := 8
	if spec.version >= 10 {
		countBits = 16
	}
	bs.appendBits(uint32(len(data)), countBits)
	for _, ch := range data {
		bs.appendBits(uint32(ch), 8)
	}

	capBits := spec.totalDataCW() * 8
	rem := capBits - len(bs.bits)
	term := 4
	if rem < term {
		term = rem
	}
	bs.appendBits(0, term)
	for len(bs.bits)%8 != 0 {
		bs.bits = append(bs.bits, false)
	}

	out := make([]byte, 0, spec.totalDataCW())
	for i := 0; i < len(bs.bits); i += 8 {
		var v byte
		for j := 0; j < 8; j++ {
			if bs.bits[i+j] {
				v |= 1 << (7 - j)
			}
		}
		out = append(out, v)
	}

	padBytes := [2]byte{0xEC, 0x11}
	for i := 0; len(out) < spec.totalDataCW(); i++ {
		out = append(out, padBytes[i%2])
	}
	return out
}

func interleaveAndAddECC(dataCW []byte, spec qrSpecM) []bool {
	numBlocks := spec.g1Blocks + spec.g2Blocks
	blocks := make([][]byte, numBlocks)
	ecBlocks := make([][]byte, numBlocks)
	rsGen := rsGeneratorPoly(spec.ecPerBlock)

	offset := 0
	maxDataLen := 0
	for i := 0; i < numBlocks; i++ {
		dataLen := spec.g1DataCW
		if i >= spec.g1Blocks {
			dataLen = spec.g2DataCW
		}
		if dataLen > maxDataLen {
			maxDataLen = dataLen
		}
		blk := make([]byte, dataLen)
		copy(blk, dataCW[offset:offset+dataLen])
		offset += dataLen
		blocks[i] = blk
		ecBlocks[i] = rsComputeRemainder(blk, rsGen)
	}

	interleaved := make([]byte, 0, spec.totalCW)
	for col := 0; col < maxDataLen; col++ {
		for b := 0; b < numBlocks; b++ {
			if col < len(blocks[b]) {
				interleaved = append(interleaved, blocks[b][col])
			}
		}
	}
	for col := 0; col < spec.ecPerBlock; col++ {
		for b := 0; b < numBlocks; b++ {
			interleaved = append(interleaved, ecBlocks[b][col])
		}
	}

	bitsOut := make([]bool, 0, len(interleaved)*8+spec.remainderBits)
	for _, cw := range interleaved {
		for i := 7; i >= 0; i-- {
			bitsOut = append(bitsOut, ((cw>>i)&1) != 0)
		}
	}
	for i := 0; i < spec.remainderBits; i++ {
		bitsOut = append(bitsOut, false)
	}
	return bitsOut
}

func gfMul(x, y byte) byte {
	var z byte
	for i := 7; i >= 0; i-- {
		if (z & 0x80) != 0 {
			z = (z << 1) ^ 0x1D
		} else {
			z <<= 1
		}
		if ((y >> i) & 1) != 0 {
			z ^= x
		}
	}
	return z
}

func rsGeneratorPoly(degree int) []byte {
	res := make([]byte, degree)
	res[degree-1] = 1
	root := byte(1)
	for i := 0; i < degree; i++ {
		for j := 0; j < degree; j++ {
			res[j] = gfMul(res[j], root)
			if j+1 < degree {
				res[j] ^= res[j+1]
			}
		}
		root = gfMul(root, 0x02)
	}
	return res
}

func rsComputeRemainder(data, gen []byte) []byte {
	deg := len(gen)
	rem := make([]byte, deg)
	for _, b := range data {
		factor := b ^ rem[0]
		copy(rem, rem[1:])
		rem[deg-1] = 0
		for i := 0; i < deg; i++ {
			rem[i] ^= gfMul(gen[i], factor)
		}
	}
	return rem
}

func placeFunctionPatterns(grid, isFunc [][]bool, spec qrSpecM) {
	n := len(grid)
	setFunc := func(r, c int, dark bool) {
		if r >= 0 && r < n && c >= 0 && c < n {
			grid[r][c] = dark
			isFunc[r][c] = true
		}
	}

	// Timing patterns
	for i := 0; i < n; i++ {
		dark := i%2 == 0
		setFunc(6, i, dark)
		setFunc(i, 6, dark)
	}

	// 3 Finder patterns + 1-module white separator
	drawFinder := func(r0, c0 int) {
		for dr := -1; dr <= 7; dr++ {
			for dc := -1; dc <= 7; dc++ {
				r, c := r0+dr, c0+dc
				if r < 0 || r >= n || c < 0 || c >= n {
					continue
				}
				dist := max(absInt(dr-3), absInt(dc-3))
				dark := dist != 2 && dist != 4
				setFunc(r, c, dark)
			}
		}
	}
	drawFinder(0, 0)
	drawFinder(0, n-7)
	drawFinder(n-7, 0)

	// Alignment patterns
	centers := spec.alignCenters
	for i, r := range centers {
		for j, c := range centers {
			// Skip if overlapping any of the 3 finder patterns
			if (i == 0 && j == 0) || (i == 0 && j == len(centers)-1) || (i == len(centers)-1 && j == 0) {
				continue
			}
			for dr := -2; dr <= 2; dr++ {
				for dc := -2; dc <= 2; dc++ {
					dist := max(absInt(dr), absInt(dc))
					setFunc(r+dr, c+dc, dist != 1)
				}
			}
		}
	}

	// Dark module
	setFunc(n-8, 8, true)

	// Reserve format info slots
	for i := 0; i <= 5; i++ {
		setFunc(8, i, false)
		setFunc(i, 8, false)
	}
	setFunc(8, 7, false)
	setFunc(8, 8, false)
	setFunc(7, 8, false)
	for i := 0; i < 8; i++ {
		setFunc(8, n-1-i, false)
	}
	for i := 0; i < 7; i++ {
		setFunc(n-1-i, 8, false)
	}

	// Reserve version info slots (V7+)
	if spec.version >= 7 {
		for i := 0; i < 6; i++ {
			for j := 0; j < 3; j++ {
				setFunc(i, n-11+j, false)
				setFunc(n-11+j, i, false)
			}
		}
	}
}

func placeDataBits(grid, isFunc [][]bool, dataBits []bool) {
	n := len(grid)
	idx := 0
	up := true
	for right := n - 1; right >= 1; right -= 2 {
		if right == 6 {
			right = 5
		}
		for step := 0; step < n; step++ {
			r := step
			if up {
				r = n - 1 - step
			}
			for dc := 0; dc < 2; dc++ {
				c := right - dc
				if !isFunc[r][c] {
					val := false
					if idx < len(dataBits) {
						val = dataBits[idx]
						idx++
					}
					grid[r][c] = val
				}
			}
		}
		up = !up
	}
}

func applyMask(grid, isFunc [][]bool, mask int) {
	n := len(grid)
	for r := 0; r < n; r++ {
		for c := 0; c < n; c++ {
			if isFunc[r][c] {
				continue
			}
			var invert bool
			switch mask {
			case 0:
				invert = (r+c)%2 == 0
			case 1:
				invert = r%2 == 0
			case 2:
				invert = c%3 == 0
			case 3:
				invert = (r+c)%3 == 0
			case 4:
				invert = (r/2+c/3)%2 == 0
			case 5:
				invert = (r*c)%2+(r*c)%3 == 0
			case 6:
				invert = ((r*c)%2+(r*c)%3)%2 == 0
			case 7:
				invert = ((r+c)%2+(r*c)%3)%2 == 0
			}
			if invert {
				grid[r][c] = !grid[r][c]
			}
		}
	}
}

func drawFormatBits(grid [][]bool, mask int) {
	n := len(grid)
	// ECC-M indicator = 00
	data := mask
	rem := data << 10
	for bits.Len(uint(rem)) >= 11 {
		rem ^= 0x537 << (bits.Len(uint(rem)) - 11)
	}
	formatBits := ((data << 10) | rem) ^ 0x5412

	bitAt := func(i int) bool {
		return ((formatBits >> i) & 1) != 0
	}

	// Copy 1: around top-left finder
	for i := 0; i <= 5; i++ {
		grid[8][i] = bitAt(14 - i)
	}
	grid[8][7] = bitAt(8)
	grid[8][8] = bitAt(7)
	grid[7][8] = bitAt(6)
	for i := 0; i <= 5; i++ {
		grid[5-i][8] = bitAt(5 - i)
	}

	// Copy 2: top-right horizontal + bottom-left vertical
	for i := 0; i < 8; i++ {
		grid[8][n-1-i] = bitAt(i)
	}
	for i := 0; i < 7; i++ {
		grid[n-1-i][8] = bitAt(14 - i)
	}
}

func drawVersionBits(grid [][]bool, version int) {
	n := len(grid)
	rem := version << 12
	for bits.Len(uint(rem)) >= 13 {
		rem ^= 0x1F25 << (bits.Len(uint(rem)) - 13)
	}
	vBits := (version << 12) | rem
	for i := 0; i < 18; i++ {
		dark := ((vBits >> i) & 1) != 0
		r := i / 3
		c := n - 11 + i%3
		grid[r][c] = dark
		grid[c][r] = dark
	}
}

func computePenalty(grid [][]bool) int {
	n := len(grid)
	penalty := 0

	// Rule 1: 5+ consecutive same-color modules in row or column
	for r := 0; r < n; r++ {
		runColor := grid[r][0]
		runLen := 1
		for c := 1; c < n; c++ {
			if grid[r][c] == runColor {
				runLen++
			} else {
				if runLen >= 5 {
					penalty += 3 + (runLen - 5)
				}
				runColor = grid[r][c]
				runLen = 1
			}
		}
		if runLen >= 5 {
			penalty += 3 + (runLen - 5)
		}
	}
	for c := 0; c < n; c++ {
		runColor := grid[0][c]
		runLen := 1
		for r := 1; r < n; r++ {
			if grid[r][c] == runColor {
				runLen++
			} else {
				if runLen >= 5 {
					penalty += 3 + (runLen - 5)
				}
				runColor = grid[r][c]
				runLen = 1
			}
		}
		if runLen >= 5 {
			penalty += 3 + (runLen - 5)
		}
	}

	// Rule 2: 2x2 same-color blocks
	for r := 0; r < n-1; r++ {
		for c := 0; c < n-1; c++ {
			v := grid[r][c]
			if grid[r][c+1] == v && grid[r+1][c] == v && grid[r+1][c+1] == v {
				penalty += 3
			}
		}
	}

	// Rule 3: 1:1:3:1:1 finder-like pattern with 4 light modules on either side
	matchFinderLike := func(seq []bool) bool {
		if len(seq) != 11 {
			return false
		}
		p1 := [11]bool{true, false, true, true, true, false, true, false, false, false, false}
		p2 := [11]bool{false, false, false, false, true, false, true, true, true, false, true}
		m1, m2 := true, true
		for i := 0; i < 11; i++ {
			if seq[i] != p1[i] {
				m1 = false
			}
			if seq[i] != p2[i] {
				m2 = false
			}
		}
		return m1 || m2
	}
	buf := make([]bool, 11)
	for r := 0; r < n; r++ {
		for c := 0; c <= n-11; c++ {
			copy(buf, grid[r][c:c+11])
			if matchFinderLike(buf) {
				penalty += 40
			}
		}
	}
	for c := 0; c < n; c++ {
		for r := 0; r <= n-11; r++ {
			for k := 0; k < 11; k++ {
				buf[k] = grid[r+k][c]
			}
			if matchFinderLike(buf) {
				penalty += 40
			}
		}
	}

	// Rule 4: proportion of dark modules
	darkCount := 0
	for r := 0; r < n; r++ {
		for c := 0; c < n; c++ {
			if grid[r][c] {
				darkCount++
			}
		}
	}
	total := n * n
	k := absInt(darkCount*20 - total*10)
	penalty += (k / total) * 10
	return penalty
}

func cloneBoolGrid(src [][]bool) [][]bool {
	out := make([][]bool, len(src))
	for i := range src {
		out[i] = make([]bool, len(src[i]))
		copy(out[i], src[i])
	}
	return out
}

func absInt(x int) int {
	if x < 0 {
		return -x
	}
	return x
}
