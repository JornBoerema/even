import { useState } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { BrowserRouter, Route, Routes } from "react-router"
import { Toaster } from "@even/ui/components/sonner"
import { ThemeProvider } from "@even/ui/lib/theme"
import { BookingManagePage, BookingPage } from "@/components/booking-page"
import { I18nProvider, useI18n } from "@/i18n"
import "./plan.css"

function NotFound() {
  const t = useI18n().t.book
  return (
    <div className="book-layout">
      <div className="book-column is-narrow">
        <main className="book-panel">
          <div className="book-notice">
            <h1>{t.goneTitle}</h1>
            <p>{t.goneBody}</p>
          </div>
        </main>
      </div>
    </div>
  )
}

/**
 * The pages of Even plannen for people without the app around them, most of them
 * without an account: a booking link (/book/<address>) and the appointment made
 * through one (/booking/<token>). On the web the shell shows these on their own.
 */
export function PlanPublic() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 15000 } } }))
  return (
    <ThemeProvider>
      <I18nProvider>
        <QueryClientProvider client={client}>
          <BrowserRouter>
            <Routes>
              <Route path="book/:slug" element={<BookingPage />} />
              <Route path="booking/:token" element={<BookingManagePage />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </BrowserRouter>
          <Toaster position="bottom-right" closeButton />
        </QueryClientProvider>
      </I18nProvider>
    </ThemeProvider>
  )
}
