export default function Toasts({ toasts, onDismiss }) {
  if (!toasts.length) return null

  return (
    <div class="toasts" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <button
          type="button"
          key={toast.id}
          class={`toast toast-${toast.kind || 'info'}`}
          onClick={() => onDismiss(toast.id)}
          title="Dismiss"
        >
          {toast.text}
        </button>
      ))}
    </div>
  )
}
