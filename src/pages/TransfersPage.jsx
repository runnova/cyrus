import TransferCard from '../components/TransferCard.jsx'

export default function TransfersPage(props) {
  const { snapshot } = props
  const idle =
    !snapshot.session &&
    !snapshot.incoming &&
    !snapshot.resume &&
    !snapshot.error &&
    snapshot.pending.length === 0

  return (
    <section class="page">
      {idle ? (
        <div class="empty">
          <h2>No transfers right now</h2>
          <p class="muted">
            Hit the paperclip on a contact card to send files. They go straight between your
            browsers over an encrypted peer to peer connection, so the Cyrus server never sees
            the bytes.
          </p>
        </div>
      ) : (
        <TransferCard {...props} inline />
      )}

      <p class="muted xfer-hint">
        Both people need a Cyrus tab open while a transfer runs. Pause/resume, backpressure and
        the speed chart all live in the transfer dialog in the corner. If your browser can't
        stream straight to disk, a received file parks in this browser's storage and shows up
        above as a pending download until you grab it.
      </p>
    </section>
  )
}
