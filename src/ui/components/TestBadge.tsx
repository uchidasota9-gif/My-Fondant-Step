/** 試験版の印（アプリ名の横。試験版でだけ出す） */
import { IS_TEST_VERSION } from '../../flavor'
import s from './TestBadge.module.css'

export function TestBadge() {
  return IS_TEST_VERSION ? <span className={s.badge}>試験版</span> : null
}
