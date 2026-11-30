/** 当時の学年（「中学2年生」「社会人3年目」など）。リストから選ぶ。 */

export type GradeStage =
  | 'preschool'
  | 'elementary'
  | 'junior'
  | 'high'
  | 'kosen'
  | 'vocational'
  | 'juniorCollege'
  | 'university'
  | 'masters'
  | 'doctoral'
  | 'ronin'
  | 'working'
  | 'other'

export interface Grade {
  stage: GradeStage
  /** 何年生・何年目（区分によっては無し） */
  year: number | null
  /** 「その他」の自由記述 */
  label: string
}

interface StageInfo {
  id: GradeStage
  label: string
  /** 選べる年数（0 なら年の指定なし） */
  maxYear: number
  unit: '年生' | '年目' | ''
}

export const GRADE_STAGES: readonly StageInfo[] = [
  { id: 'preschool', label: '未就学', maxYear: 0, unit: '' },
  { id: 'elementary', label: '小学', maxYear: 6, unit: '年生' },
  { id: 'junior', label: '中学', maxYear: 3, unit: '年生' },
  { id: 'high', label: '高校', maxYear: 4, unit: '年生' },
  { id: 'kosen', label: '高専', maxYear: 5, unit: '年生' },
  { id: 'vocational', label: '専門学校', maxYear: 4, unit: '年生' },
  { id: 'juniorCollege', label: '短大', maxYear: 3, unit: '年生' },
  { id: 'university', label: '大学', maxYear: 6, unit: '年生' },
  { id: 'masters', label: '大学院（修士）', maxYear: 3, unit: '年生' },
  { id: 'doctoral', label: '大学院（博士）', maxYear: 5, unit: '年生' },
  { id: 'ronin', label: '浪人', maxYear: 0, unit: '' },
  { id: 'working', label: '社会人', maxYear: 50, unit: '年目' },
  { id: 'other', label: 'その他', maxYear: 0, unit: '' },
]

export function stageInfo(stage: GradeStage): StageInfo {
  return GRADE_STAGES.find((s) => s.id === stage) ?? GRADE_STAGES[GRADE_STAGES.length - 1]
}

export function formatGrade(grade: Grade | null): string {
  if (!grade) return ''
  const info = stageInfo(grade.stage)
  if (grade.stage === 'other') return grade.label.trim()
  if (info.maxYear === 0 || grade.year === null) return info.label
  return `${info.label}${grade.year}${info.unit}`
}

/** 並べ替え・絞り込み用の安定したキー */
export function gradeKey(grade: Grade | null): string {
  if (!grade) return ''
  if (grade.stage === 'other') return `other:${grade.label.trim()}`
  return `${grade.stage}:${grade.year ?? ''}`
}
