package syncclient

import (
	"encoding/binary"
	"math/bits"
	"sync"
)

const (
	argon2Version  = 0x13
	argon2ModeID   = 2
	argon2SyncPts  = 4
	argon2BlockLen = 1024
)

type argon2Block [128]uint64

// Argon2idKey derives a key of length keyLen from password and salt using RFC 9106 Argon2id.
// timeCost is the number of passes (t >= 1), memoryKiB is the memory size in KiB (m >= 8*threads),
// and threads is the parallelism degree (p >= 1).
func Argon2idKey(password, salt []byte, timeCost, memoryKiB uint32, threads uint8, keyLen uint32) []byte {
	return argon2idDerive(password, salt, nil, nil, timeCost, memoryKiB, threads, keyLen)
}

func argon2idDerive(password, salt, secret, aad []byte, timeCost, memoryKiB uint32, threads uint8, keyLen uint32) []byte {
	if timeCost == 0 {
		panic("syncclient: argon2id timeCost must be >= 1")
	}
	if threads == 0 {
		panic("syncclient: argon2id threads must be >= 1")
	}
	if keyLen == 0 {
		panic("syncclient: argon2id keyLen must be >= 1")
	}

	p := uint32(threads)
	if memoryKiB < 2*argon2SyncPts*p {
		memoryKiB = 2 * argon2SyncPts * p
	}

	h0 := argon2InitialHash(password, salt, secret, aad, timeCost, memoryKiB, p, keyLen)

	segLen := memoryKiB / (p * argon2SyncPts)
	laneLen := segLen * argon2SyncPts
	totalBlocks := laneLen * p

	mem := make([]argon2Block, totalBlocks)
	var blockBuf [argon2BlockLen]byte
	var h0Input [72]byte
	copy(h0Input[:64], h0[:])

	for lane := uint32(0); lane < p; lane++ {
		binary.LittleEndian.PutUint32(h0Input[64:68], 0)
		binary.LittleEndian.PutUint32(h0Input[68:72], lane)
		blake2bVariableHash(blockBuf[:], h0Input[:])
		decodeBlock(&mem[lane*laneLen], blockBuf[:])

		binary.LittleEndian.PutUint32(h0Input[64:68], 1)
		blake2bVariableHash(blockBuf[:], h0Input[:])
		decodeBlock(&mem[lane*laneLen+1], blockBuf[:])
	}

	for pass := uint32(0); pass < timeCost; pass++ {
		for slice := uint32(0); slice < argon2SyncPts; slice++ {
			if p == 1 {
				fillSegment(mem, pass, 0, slice, segLen, laneLen, totalBlocks, timeCost, p)
			} else {
				var wg sync.WaitGroup
				wg.Add(int(p))
				for lane := uint32(0); lane < p; lane++ {
					go func(l uint32) {
						defer wg.Done()
						fillSegment(mem, pass, l, slice, segLen, laneLen, totalBlocks, timeCost, p)
					}(lane)
				}
				wg.Wait()
			}
		}
	}

	// Final block = XOR of the last block in each lane.
	finalBlock := mem[laneLen-1]
	for lane := uint32(1); lane < p; lane++ {
		last := &mem[lane*laneLen+laneLen-1]
		for i := range finalBlock {
			finalBlock[i] ^= last[i]
		}
	}

	encodeBlock(blockBuf[:], &finalBlock)
	out := make([]byte, keyLen)
	blake2bVariableHash(out, blockBuf[:])

	// Zero working state.
	for i := range blockBuf {
		blockBuf[i] = 0
	}
	for i := range h0 {
		h0[i] = 0
	}
	for i := range h0Input {
		h0Input[i] = 0
	}
	return out
}

func argon2InitialHash(password, salt, secret, aad []byte, timeCost, memoryKiB, threads, keyLen uint32) [64]byte {
	var b blake2bState
	b.init(64)

	var tmp [4]byte
	writeU32 := func(v uint32) {
		binary.LittleEndian.PutUint32(tmp[:], v)
		b.write(tmp[:])
	}
	writeBytes := func(data []byte) {
		writeU32(uint32(len(data)))
		if len(data) > 0 {
			b.write(data)
		}
	}

	writeU32(threads)
	writeU32(keyLen)
	writeU32(memoryKiB)
	writeU32(timeCost)
	writeU32(argon2Version)
	writeU32(argon2ModeID)
	writeBytes(password)
	writeBytes(salt)
	writeBytes(secret)
	writeBytes(aad)

	var out [64]byte
	b.sum(out[:])
	return out
}

func fillSegment(mem []argon2Block, pass, lane, slice, segLen, laneLen, totalBlocks, timeCost, lanes uint32) {
	// Argon2id uses data-independent addressing (Argon2i) for the first half of pass 0,
	// and data-dependent addressing (Argon2d) for all subsequent slices and passes.
	dataIndependent := pass == 0 && slice < argon2SyncPts/2

	var zeroBlock, inputBlock, addrBlock argon2Block
	if dataIndependent {
		inputBlock[0] = uint64(pass)
		inputBlock[1] = uint64(lane)
		inputBlock[2] = uint64(slice)
		inputBlock[3] = uint64(totalBlocks)
		inputBlock[4] = uint64(timeCost)
		inputBlock[5] = uint64(argon2ModeID)
	}

	startIdx := uint32(0)
	if pass == 0 && slice == 0 {
		startIdx = 2
		if dataIndependent {
			inputBlock[6]++
			processBlock(&addrBlock, &zeroBlock, &inputBlock, false)
			processBlock(&addrBlock, &zeroBlock, &addrBlock, false)
		}
	}

	laneOffset := lane * laneLen
	currIdx := slice*segLen + startIdx
	var prevIdx uint32
	if currIdx == 0 {
		prevIdx = laneLen - 1
	} else {
		prevIdx = currIdx - 1
	}

	for i := startIdx; i < segLen; i++ {
		var pseudoRand uint64
		if dataIndependent {
			if i%128 == 0 {
				inputBlock[6]++
				processBlock(&addrBlock, &zeroBlock, &inputBlock, false)
				processBlock(&addrBlock, &zeroBlock, &addrBlock, false)
			}
			pseudoRand = addrBlock[i%128]
		} else {
			pseudoRand = mem[laneOffset+prevIdx][0]
		}

		refLane := uint32(pseudoRand>>32) % lanes
		if pass == 0 && slice == 0 {
			refLane = lane
		}

		refIdx := indexAlpha(pass, slice, i, segLen, laneLen, uint32(pseudoRand), refLane == lane)
		dst := &mem[laneOffset+currIdx]
		prev := &mem[laneOffset+prevIdx]
		ref := &mem[refLane*laneLen+refIdx]

		processBlock(dst, prev, ref, pass > 0)

		prevIdx = currIdx
		currIdx++
	}
}

func indexAlpha(pass, slice, index, segLen, laneLen, pseudoRand uint32, sameLane bool) uint32 {
	var refAreaSize uint32
	if pass == 0 {
		if slice == 0 {
			refAreaSize = index - 1
		} else if sameLane {
			refAreaSize = slice*segLen + index - 1
		} else {
			refAreaSize = slice * segLen
			if index == 0 {
				refAreaSize--
			}
		}
	} else {
		if sameLane {
			refAreaSize = laneLen - segLen + index - 1
		} else {
			refAreaSize = laneLen - segLen
			if index == 0 {
				refAreaSize--
			}
		}
	}

	relPos := uint64(pseudoRand)
	relPos = (relPos * relPos) >> 32
	relPos = uint64(refAreaSize) - 1 - ((uint64(refAreaSize) * relPos) >> 32)

	startPos := uint32(0)
	if pass != 0 && slice != argon2SyncPts-1 {
		startPos = (slice + 1) * segLen
	}
	return (startPos + uint32(relPos)) % laneLen
}

func blamkaG(a, b, c, d uint64) (uint64, uint64, uint64, uint64) {
	a = a + b + 2*uint64(uint32(a))*uint64(uint32(b))
	d = bits.RotateLeft64(d^a, -32)
	c = c + d + 2*uint64(uint32(c))*uint64(uint32(d))
	b = bits.RotateLeft64(b^c, -24)
	a = a + b + 2*uint64(uint32(a))*uint64(uint32(b))
	d = bits.RotateLeft64(d^a, -16)
	c = c + d + 2*uint64(uint32(c))*uint64(uint32(d))
	b = bits.RotateLeft64(b^c, -63)
	return a, b, c, d
}

func blamkaRound(v0, v1, v2, v3, v4, v5, v6, v7, v8, v9, v10, v11, v12, v13, v14, v15 *uint64) {
	*v0, *v4, *v8, *v12 = blamkaG(*v0, *v4, *v8, *v12)
	*v1, *v5, *v9, *v13 = blamkaG(*v1, *v5, *v9, *v13)
	*v2, *v6, *v10, *v14 = blamkaG(*v2, *v6, *v10, *v14)
	*v3, *v7, *v11, *v15 = blamkaG(*v3, *v7, *v11, *v15)

	*v0, *v5, *v10, *v15 = blamkaG(*v0, *v5, *v10, *v15)
	*v1, *v6, *v11, *v12 = blamkaG(*v1, *v6, *v11, *v12)
	*v2, *v7, *v8, *v13 = blamkaG(*v2, *v7, *v8, *v13)
	*v3, *v4, *v9, *v14 = blamkaG(*v3, *v4, *v9, *v14)
}

func processBlock(out, in1, in2 *argon2Block, xor bool) {
	var r, z argon2Block
	for i := range r {
		r[i] = in1[i] ^ in2[i]
	}
	z = r

	// Row-wise Blake2b permutation (8 groups of 16 uint64s).
	for i := 0; i < 128; i += 16 {
		blamkaRound(
			&z[i+0], &z[i+1], &z[i+2], &z[i+3],
			&z[i+4], &z[i+5], &z[i+6], &z[i+7],
			&z[i+8], &z[i+9], &z[i+10], &z[i+11],
			&z[i+12], &z[i+13], &z[i+14], &z[i+15],
		)
	}

	// Column-wise Blake2b permutation (8 groups of 2-word columns).
	for i := 0; i < 16; i += 2 {
		blamkaRound(
			&z[i+0], &z[i+1], &z[i+16], &z[i+17],
			&z[i+32], &z[i+33], &z[i+48], &z[i+49],
			&z[i+64], &z[i+65], &z[i+80], &z[i+81],
			&z[i+96], &z[i+97], &z[i+112], &z[i+113],
		)
	}

	if xor {
		for i := range out {
			out[i] ^= r[i] ^ z[i]
		}
	} else {
		for i := range out {
			out[i] = r[i] ^ z[i]
		}
	}
}

func decodeBlock(dst *argon2Block, src []byte) {
	for i := range dst {
		dst[i] = binary.LittleEndian.Uint64(src[i*8:])
	}
}

func encodeBlock(dst []byte, src *argon2Block) {
	for i := range src {
		binary.LittleEndian.PutUint64(dst[i*8:], src[i])
	}
}

// blake2bVariableHash computes Argon2's H'(len(out), in) variable-length BLAKE2b hash.
func blake2bVariableHash(out, in []byte) {
	var lenBuf [4]byte
	binary.LittleEndian.PutUint32(lenBuf[:], uint32(len(out)))

	if len(out) <= 64 {
		var st blake2bState
		st.init(len(out))
		st.write(lenBuf[:])
		st.write(in)
		st.sum(out)
		return
	}

	var v [64]byte
	var st blake2bState
	st.init(64)
	st.write(lenBuf[:])
	st.write(in)
	st.sum(v[:])

	copy(out[:32], v[:32])
	out = out[32:]

	for len(out) > 64 {
		st.init(64)
		st.write(v[:])
		st.sum(v[:])
		copy(out[:32], v[:32])
		out = out[32:]
	}

	st.init(len(out))
	st.write(v[:])
	st.sum(out)
}

// ---- Pure-Go RFC 7693 BLAKE2b (unkeyed, digest length 1..64 bytes) ----

var blake2bIV = [8]uint64{
	0x6a09e667f3bcc908, 0xbb67ae8584caa73b,
	0x3c6ef372fe94f82b, 0xa54ff53a5f1d36f1,
	0x510e527fade682d1, 0x9b05688c2b3e6c1f,
	0x1f83d9abfb41bd6b, 0x5be0cd19137e2179,
}

var blake2bSigma = [12][16]uint8{
	{0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15},
	{14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3},
	{11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4},
	{7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8},
	{9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13},
	{2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9},
	{12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11},
	{13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10},
	{6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5},
	{10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0},
	{0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15},
	{14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3},
}

type blake2bState struct {
	h      [8]uint64
	t      [2]uint64
	buf    [128]byte
	bufLen int
	size   int
}

func (s *blake2bState) init(outLen int) {
	s.h = blake2bIV
	s.h[0] ^= 0x01010000 ^ uint64(outLen)
	s.t[0] = 0
	s.t[1] = 0
	s.bufLen = 0
	s.size = outLen
}

func (s *blake2bState) write(p []byte) {
	for len(p) > 0 {
		if s.bufLen == 128 {
			s.addCounter(128)
			s.compress(&s.buf, false)
			s.bufLen = 0
		}
		n := copy(s.buf[s.bufLen:], p)
		s.bufLen += n
		p = p[n:]
	}
}

func (s *blake2bState) addCounter(n uint64) {
	s.t[0] += n
	if s.t[0] < n {
		s.t[1]++
	}
}

func (s *blake2bState) sum(out []byte) {
	s.addCounter(uint64(s.bufLen))
	for i := s.bufLen; i < 128; i++ {
		s.buf[i] = 0
	}
	s.compress(&s.buf, true)

	var digest [64]byte
	for i := 0; i < 8; i++ {
		binary.LittleEndian.PutUint64(digest[i*8:], s.h[i])
	}
	copy(out[:s.size], digest[:s.size])
}

func (s *blake2bState) compress(block *[128]byte, final bool) {
	var m [16]uint64
	for i := 0; i < 16; i++ {
		m[i] = binary.LittleEndian.Uint64(block[i*8:])
	}

	var v [16]uint64
	copy(v[:8], s.h[:])
	copy(v[8:], blake2bIV[:])
	v[12] ^= s.t[0]
	v[13] ^= s.t[1]
	if final {
		v[14] = ^v[14]
	}

	mix := func(a, b, c, d int, x, y uint64) {
		v[a] = v[a] + v[b] + x
		v[d] = bits.RotateLeft64(v[d]^v[a], -32)
		v[c] = v[c] + v[d]
		v[b] = bits.RotateLeft64(v[b]^v[c], -24)
		v[a] = v[a] + v[b] + y
		v[d] = bits.RotateLeft64(v[d]^v[a], -16)
		v[c] = v[c] + v[d]
		v[b] = bits.RotateLeft64(v[b]^v[c], -63)
	}

	for r := 0; r < 12; r++ {
		sig := &blake2bSigma[r]
		mix(0, 4, 8, 12, m[sig[0]], m[sig[1]])
		mix(1, 5, 9, 13, m[sig[2]], m[sig[3]])
		mix(2, 6, 10, 14, m[sig[4]], m[sig[5]])
		mix(3, 7, 11, 15, m[sig[6]], m[sig[7]])

		mix(0, 5, 10, 15, m[sig[8]], m[sig[9]])
		mix(1, 6, 11, 12, m[sig[10]], m[sig[11]])
		mix(2, 7, 8, 13, m[sig[12]], m[sig[13]])
		mix(3, 4, 9, 14, m[sig[14]], m[sig[15]])
	}

	for i := 0; i < 8; i++ {
		s.h[i] ^= v[i] ^ v[i+8]
	}
}

// ZeroBytes overwrites sensitive key bytes in place.
func ZeroBytes(b []byte) {
	for i := range b {
		b[i] = 0
	}
}
