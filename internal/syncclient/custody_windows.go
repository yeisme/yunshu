//go:build windows

package syncclient

import (
	"errors"
	"fmt"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const windowsCustodyRegPath = `Software\Yunshu\SyncCustody`

var (
	crypt32DLL             = windows.NewLazySystemDLL("crypt32.dll")
	procCryptProtectData   = crypt32DLL.NewProc("CryptProtectData")
	procCryptUnprotectData = crypt32DLL.NewProc("CryptUnprotectData")
)

type windowsDPAPICustody struct{}

func newPlatformCustody() TokenCustody {
	return &windowsDPAPICustody{}
}

func (w *windowsDPAPICustody) Mode() string { return "windows_dpapi" }

func (w *windowsDPAPICustody) Save(profileID, hubID string, bundle CustodyBundle) error {
	keyName, err := CustodyKey(profileID, hubID)
	if err != nil {
		return err
	}
	raw, err := encodeCustodyBundle(bundle)
	if err != nil {
		return err
	}
	protected, err := dpapiProtect(raw)
	if err != nil {
		return err
	}
	regKey, _, err := registry.CreateKey(registry.CURRENT_USER, windowsCustodyRegPath, registry.SET_VALUE)
	if err != nil {
		return fmt.Errorf("syncclient: open windows registry custody key: %w", err)
	}
	defer regKey.Close()
	if err := regKey.SetBinaryValue(keyName, protected); err != nil {
		return fmt.Errorf("syncclient: write windows registry custody value: %w", err)
	}
	return nil
}

func (w *windowsDPAPICustody) Load(profileID, hubID string) (CustodyBundle, error) {
	keyName, err := CustodyKey(profileID, hubID)
	if err != nil {
		return CustodyBundle{}, err
	}
	regKey, err := registry.OpenKey(registry.CURRENT_USER, windowsCustodyRegPath, registry.QUERY_VALUE)
	if err != nil {
		if errors.Is(err, registry.ErrNotExist) {
			return CustodyBundle{}, ErrCustodyNotFound
		}
		return CustodyBundle{}, fmt.Errorf("syncclient: open windows registry custody key: %w", err)
	}
	defer regKey.Close()
	protected, _, err := regKey.GetBinaryValue(keyName)
	if err != nil {
		if errors.Is(err, registry.ErrNotExist) {
			return CustodyBundle{}, ErrCustodyNotFound
		}
		return CustodyBundle{}, fmt.Errorf("syncclient: read windows registry custody value: %w", err)
	}
	raw, err := dpapiUnprotect(protected)
	if err != nil {
		return CustodyBundle{}, err
	}
	return decodeCustodyBundle(raw)
}

func (w *windowsDPAPICustody) Delete(profileID, hubID string) error {
	keyName, err := CustodyKey(profileID, hubID)
	if err != nil {
		return err
	}
	regKey, err := registry.OpenKey(registry.CURRENT_USER, windowsCustodyRegPath, registry.SET_VALUE)
	if err != nil {
		if errors.Is(err, registry.ErrNotExist) {
			return nil
		}
		return err
	}
	defer regKey.Close()
	if err := regKey.DeleteValue(keyName); err != nil && !errors.Is(err, registry.ErrNotExist) {
		return err
	}
	return nil
}

type dataBlob struct {
	cbData uint32
	pbData *byte
}

func newDataBlob(b []byte) *dataBlob {
	if len(b) == 0 {
		return &dataBlob{}
	}
	return &dataBlob{cbData: uint32(len(b)), pbData: &b[0]}
}

func (b *dataBlob) bytes() []byte {
	if b == nil || b.cbData == 0 || b.pbData == nil {
		return nil
	}
	out := make([]byte, b.cbData)
	copy(out, unsafe.Slice(b.pbData, b.cbData))
	return out
}

func dpapiProtect(plain []byte) ([]byte, error) {
	inBlob := newDataBlob(plain)
	var outBlob dataBlob
	r1, _, err := procCryptProtectData.Call(
		uintptr(unsafe.Pointer(inBlob)),
		0, 0, 0, 0,
		0x1, // CRYPTPROTECT_UI_FORBIDDEN
		uintptr(unsafe.Pointer(&outBlob)),
	)
	if r1 == 0 {
		return nil, fmt.Errorf("syncclient: CryptProtectData failed: %w", err)
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(outBlob.pbData)))
	return outBlob.bytes(), nil
}

func dpapiUnprotect(cipherBytes []byte) ([]byte, error) {
	inBlob := newDataBlob(cipherBytes)
	var outBlob dataBlob
	r1, _, err := procCryptUnprotectData.Call(
		uintptr(unsafe.Pointer(inBlob)),
		0, 0, 0, 0,
		0x1, // CRYPTPROTECT_UI_FORBIDDEN
		uintptr(unsafe.Pointer(&outBlob)),
	)
	if r1 == 0 {
		return nil, fmt.Errorf("syncclient: CryptUnprotectData failed: %w", err)
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(outBlob.pbData)))
	return outBlob.bytes(), nil
}
