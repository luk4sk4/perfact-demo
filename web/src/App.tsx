import { Component, lazy, Suspense, type ReactNode } from 'react'
import { Route, Routes, useLocation, useParams } from 'react-router-dom'
import { Shell } from './components/Shell'
import { SourceProvider } from './components/source'
import { Empty, Loading, Notice } from './components/ui'
import Ask from './views/Ask'
import Question from './views/Question'

// Lo pesado (visor de PDF, grafo) se carga solo al entrar en su vista.
const Write = lazy(async () => {
  const { App, firstSync } = await import('./write/App')
  await firstSync() // los textos escritos en otro sitio, antes de abrir ninguno
  return { default: App }
})
const Paper = lazy(() => import('./views/Paper'))
const Search = lazy(() => import('./views/Search'))
const Library = lazy(() => import('./views/Library'))
const Wanted = lazy(() => import('./views/Wanted'))
const Tables = lazy(() => import('./views/Tables'))
const TableView = lazy(() => import('./views/TableView'))
const Graph = lazy(() => import('./views/Graph'))
const Alerts = lazy(() => import('./views/Alerts'))
const Settings = lazy(() => import('./views/Settings'))

/** Si una vista falla, se queda el menú y un aviso; cambiar de vista lo limpia. */
class Guard extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <Notice tone="error" action={<button className="btn btn-sm" onClick={() => location.reload()}>Recargar</button>}>
        Esta vista ha fallado al pintarse: {this.state.error.message}
      </Notice>
    )
  }
}

const NotFound = () => <Empty title="Esta página no existe.">Vuelve a Escribir desde el menú.</Empty>

/** Las fichas van por número: otra cosa en la dirección no llega al servidor. */
function ById({ children }: { children: ReactNode }) {
  return /^\d+$/.test(useParams().id ?? '') ? children : <NotFound />
}

export default function App() {
  const { pathname } = useLocation()
  return (
    <SourceProvider>
    <Shell>
      <Guard key={pathname}>
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/" element={<Write />} />
          <Route path="/preguntar" element={<Ask />} />
          <Route path="/pregunta/:id" element={<ById><Question /></ById>} />
          <Route path="/paper/:id" element={<ById><Paper /></ById>} />
          <Route path="/buscar" element={<Search />} />
          <Route path="/biblioteca" element={<Library />} />
          <Route path="/faltan" element={<Wanted />} />
          <Route path="/tablas" element={<Tables />} />
          <Route path="/tablas/:id" element={<ById><TableView /></ById>} />
          <Route path="/grafo" element={<Graph />} />
          <Route path="/grafo/:id" element={<Graph />} />
          <Route path="/alertas" element={<Alerts />} />
          <Route path="/ajustes" element={<Settings />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Suspense>
      </Guard>
    </Shell>
    </SourceProvider>
  )
}
