// Figma "Jira / Ticket key" (338:32107): the key in Geist Mono on --bg-raised with a 1px
// --line-default border. Neutral in every state — never coloured by type or status (design
// brief §The one rule). Used by the picker rows and the detail header; JI-6/JI-7 reuse it.

import './ticket-picker.css';

export function TicketKey({ value, className }: { value: string; className?: string }): JSX.Element {
  return <span className={className ? `ticket-key ${className}` : 'ticket-key'}>{value}</span>;
}
