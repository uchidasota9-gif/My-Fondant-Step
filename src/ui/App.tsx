/**
 * ルーティング（GitHub Pages で再読み込みしても 404 にならないよう、ハッシュ方式）。
 * 最初に開くタイムライン以外の画面は、必要になったときに読み込む（オフライン用に事前保存される）。
 */
import { createHashRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { FeedbackProvider } from './components/Feedback'
import { Layout } from './layout/Layout'
import { NotFoundPage } from './pages/NotFoundPage'
import { TimelinePage } from './pages/TimelinePage'
import { ArchiveProvider } from './state/archive'

const router = createHashRouter([
  {
    path: '/',
    element: <Layout />,
    hydrateFallbackElement: null,
    children: [
      { index: true, element: <TimelinePage /> },
      { path: 'memory/new', lazy: async () => ({ Component: (await import('./pages/MemoryEditPage')).MemoryEditPage }) },
      { path: 'memory/:id', lazy: async () => ({ Component: (await import('./pages/MemoryDetailPage')).MemoryDetailPage }) },
      { path: 'memory/:id/edit', lazy: async () => ({ Component: (await import('./pages/MemoryEditPage')).MemoryEditPage }) },
      { path: 'songs', lazy: async () => ({ Component: (await import('./pages/SongsPages')).SongsPage }) },
      { path: 'songs/import', lazy: async () => ({ Component: (await import('./pages/SongImportPage')).SongImportPage }) },
      { path: 'songs/folders/:id', lazy: async () => ({ Component: (await import('./pages/SongsPages')).FolderPage }) },
      { path: 'songs/:id', lazy: async () => ({ Component: (await import('./pages/SongsPages')).SongDetailPage }) },
      { path: 'groups', lazy: async () => ({ Component: (await import('./pages/GroupsPages')).GroupsPage }) },
      { path: 'groups/new', lazy: async () => ({ Component: (await import('./pages/GroupsPages')).GroupEditPage }) },
      { path: 'groups/:id', lazy: async () => ({ Component: (await import('./pages/GroupsPages')).GroupDetailPage }) },
      { path: 'groups/:id/edit', lazy: async () => ({ Component: (await import('./pages/GroupsPages')).GroupEditPage }) },
      { path: 'search', lazy: async () => ({ Component: (await import('./pages/SearchPage')).SearchPage }) },
      { path: 'settings', lazy: async () => ({ Component: (await import('./pages/SettingsPage')).SettingsPage }) },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
])

export function App() {
  return (
    <ArchiveProvider>
      <FeedbackProvider>
        <RouterProvider router={router} />
      </FeedbackProvider>
    </ArchiveProvider>
  )
}
