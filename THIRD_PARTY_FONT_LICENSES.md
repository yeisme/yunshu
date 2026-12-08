# Third-Party Font Licenses (Commercial Distribution Compliance)

Yunshu bundles offline web fonts (`web/public/fonts/*.woff2`) solely for local, zero-CDN rendering inside the Yunshu application. Every bundled font is licensed under the **SIL Open Font License, Version 1.1 (SIL OFL 1.1)**, which explicitly permits bundling, embedding, redistribution, and commercial sale alongside software products subject to the conditions reproduced in full below.

No font software is sold standalone, and no external font CDN is contacted at runtime.

---

## Bundled Fonts Inventory

| Font Family | Version | Bundled Files (`web/public/fonts/`) | License | Upstream Source URL | Copyright & Reserved Font Name Notice |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Inter** | `4.1` (`4.001`) | `Inter-Regular.woff2` (400)<br>`Inter-Medium.woff2` (500)<br>`Inter-SemiBold.woff2` (600)<br>`Inter-Bold.woff2` (700) | SIL OFL 1.1 | https://github.com/rsms/inter/releases/tag/v4.1 | `Copyright (c) 2016 The Inter Project Authors (https://github.com/rsms/inter)` |
| **JetBrains Mono** | `2.304` | `JetBrainsMono-Regular.woff2` (400)<br>`JetBrainsMono-Medium.woff2` (500)<br>`JetBrainsMono-SemiBold.woff2` (600) | SIL OFL 1.1 | https://github.com/JetBrains/JetBrainsMono/releases/tag/v2.304 | `Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono)` |
| **Noto Sans SC** (思源黑体) | `2.004` | `NotoSansSC-Regular-Subset.woff2` (400)<br>`NotoSansSC-SemiBold-Subset.woff2` (600) | SIL OFL 1.1 | https://github.com/notofonts/noto-cjk/tree/main/Sans | `© 2014-2021 Adobe (http://www.adobe.com/), with Reserved Font Name 'Source'.` (Distributed under the Noto Sans SC name without using the reserved name `Source`; instanced & WOFF2-subsetted for web delivery.) |
| **LXGW WenKai** (霞鹜文楷) | `1.530` | `LXGWWenKai-Regular-Subset.woff2` (400)<br>`LXGWWenKai-Medium-Subset.woff2` (500/600) | SIL OFL 1.1 | https://github.com/lxgw/LxgwWenKai/releases/tag/v1.530 | `Copyright 2021-2026 LXGW (https://github.com/lxgw/LxgwWenKai), with Reserved Font Name '霞鹜', '霞鶩', '落霞孤鹜', '落霞孤鶩' and 'LXGW'.`<br>`Copyright 2020 The Klee Project Authors (https://github.com/fontworks-fonts/Klee)`<br>See Additional Permission reproduced below for web-font WOFF2 subset delivery. |
| **Noto Serif SC** (思源宋体) | `2.003` | `NotoSerifSC-Regular-Subset.woff2` (400)<br>`NotoSerifSC-SemiBold-Subset.woff2` (600) | SIL OFL 1.1 | https://github.com/notofonts/noto-cjk/tree/main/Serif | `© 2017-2024 Adobe (http://www.adobe.com/).` (Instanced & WOFF2-subsetted for web delivery.) |

### CJK Subset Specification

The six Chinese WOFF2 files (`NotoSansSC-*`, `LXGWWenKai-*`, `NotoSerifSC-*`) are static WOFF2 subsets built from the official upstream SIL OFL 1.1 releases using `fonttools` + Brotli WOFF2 compression, covering:

- All **3,755** GB2312 Level-1 common Simplified Chinese characters (一级常用汉字) plus Yunshu UI/domain CJK characters (**3,786** Simplified Chinese characters total);
- Printable ASCII, CJK symbols & punctuation (`U+3000–U+303F`), fullwidth forms (`U+FF00–U+FF60`), currency symbols, dashes, quotes, and common numeric/math glyphs.
- CSS `@font-face` declarations in `web/src/styles/fonts.css` reference `local(...)` first so users with full desktop fonts installed receive 100% CJK glyph coverage locally, with seamless fallback to the bundled offline WOFF2 subsets and OS native CJK fallback fonts.

### LXGW WenKai Author Additional Permission (Verbatim)

> Copyright 2021-2026 LXGW (https://github.com/lxgw/LxgwWenKai), with Reserved Font Name '霞鹜', '霞鶩', '落霞孤鹜', '落霞孤鶩' and 'LXGW'. [ADDITIONAL PERMISSION] The Reserved Font Names '霞鹜', '霞鶩', '落霞孤鹜', '落霞孤鶩' and 'LXGW' may continue to be used in Modified Versions recompiled from the Original Version, without modifications to the font source code; or in Modified Versions subsetted or converted to other formats (e.g., WOFF/WOFF2) solely for web font delivery, provided such Modified Versions are not made available as installable desktop fonts (e.g., on mainstream platforms like Google Fonts, or third-party non-commercial platforms recognized by the author @lxgw; other web font platforms please contact the author @lxgw for confirmation).
> Copyright 2020 The Klee Project Authors (https://github.com/fontworks-fonts/Klee)

---

## Full Text of SIL Open Font License Version 1.1

```text
-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font
creation efforts of academic and linguistic communities, and to
provide a free and open framework in which fonts may be shared and
improved in partnership with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply to
any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software
components as distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to,
deleting, or substituting -- in part or in whole -- any of the
components of the Original Version, by changing formats or by porting
the Font Software to a new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed,
modify, redistribute, and sell modified and unmodified copies of the
Font Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components, in
Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the
corresponding Copyright Holder. This restriction only applies to the
primary font name as presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created using
the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF OR IN CONNECTION WITH THE USE OR INABILITY TO USE THE
FONT SOFTWARE OR FROM OTHER DEALINGS IN THE FONT SOFTWARE.
```
