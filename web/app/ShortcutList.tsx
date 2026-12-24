import { shortcuts } from "./commands";

export function ShortcutList({ items = shortcuts }: { items?: typeof shortcuts }) {
  return (
    <dl>
      {items.map(([key, description]) => (
        <div key={key}>
          <dt>
            <kbd>{key}</kbd>
          </dt>
          <dd>{description}</dd>
        </div>
      ))}
    </dl>
  );
}
