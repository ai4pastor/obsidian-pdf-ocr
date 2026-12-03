// 출처: IeumOffice (https://github.com/pblsketch/ieumoffice, e985f720f443) packages/ppt2pptx/src/container.ts
// GenOffice — Copyright 2026 Mainfunc, Inc. · Apache License 2.0 (THIRD_PARTY_NOTICES.md 참고)
// A4P 문서 변환에 넣으며 고친 곳: import 경로  — 아래에 「A4P:」 주석으로 표시
import { openOle2Container, type Ole2Limits } from '../compound-file/index'

import { LegacyPptError } from './errors'
import { ENCRYPTED_CURRENT_USER_TOKEN, currentUserInfo } from './ppt'

/** Caps mirror the other legacy importers: fail fast, never walk gigabytes. */
const PPT_LIMITS: Ole2Limits = {
  maxBytes: 256 * 1024 * 1024,
  maxStreamBytes: 128 * 1024 * 1024,
}

/**
 * Open a legacy .ppt container. The OLE2/CFB parsing itself is the shared
 * opener in @genoffice/compound-file (one copy across the legacy importers,
 * with the 8-byte signature and 512-byte header checks); this layer adds the
 * PowerPoint-specific checks: the presentation stream exists and the deck is
 * not password-protected (CurrentUserAtom headerToken 0xF3D1C4DF).
 */
export function openPptContainer(bytes: Uint8Array): {
  document: Uint8Array
  currentUser: Uint8Array | null
  pictures: Uint8Array | null
} {
  const opened = openOle2Container(bytes, PPT_LIMITS)
  if (!opened.ok) throw new LegacyPptError(opened.code, opened.detail)
  const container = opened.container
  const document = container.stream('PowerPoint Document')
  if (!document) {
    throw new LegacyPptError(
      'missing_stream',
      'the OLE2 container has no PowerPoint Document stream',
    )
  }
  const currentUser = container.stream('Current User') ?? null
  if (currentUser) {
    const info = currentUserInfo(currentUser)
    // an encrypted deck still has a readable Current User stream; the
    // presentation stream is encrypted, so fail before walking it
    if (info?.headerToken === ENCRYPTED_CURRENT_USER_TOKEN) {
      throw new LegacyPptError('encrypted')
    }
  }
  return { document, currentUser, pictures: container.stream('Pictures') ?? null }
}
