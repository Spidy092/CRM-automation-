import { useFiles } from '@/api/files';
import { Button } from '@/components/ui/button';

export function MetaHeaderImageField({ value, disabled, onChange }: {
  value: string;
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  const { data, isLoading, error, refetch } = useFiles();
  const images = data?.filter((file) =>
    ['image/jpeg', 'image/png'].includes(file.mime_type) &&
    file.size_bytes <= 5 * 1024 * 1024 &&
    file.url.startsWith('https://'),
  );

  if (isLoading) return <p>Loading images…</p>;
  if (error) return (
    <div role="alert">
      <p>Could not load images from Files.</p>
      <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>Retry</Button>
    </div>
  );
  if (!images?.length) return (
    <div>
      <p>Add a JPEG or PNG up to 5 MB in Content → Files.</p>
      <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>Refresh images</Button>
    </div>
  );

  const selected = images.find((image) => image.id === value);
  return (
    <label className="space-y-1">
      <span className="font-medium">Header image from Files</span>
      <select
        className="block w-full rounded-md border border-slate-300 bg-white p-2"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">Select an image</option>
        {images.map(({ id, filename }) => <option key={id} value={id}>{filename}</option>)}
      </select>
      {selected && (
        <img
          src={selected.url}
          alt="WhatsApp header preview"
          className="max-h-40 max-w-full rounded object-contain"
        />
      )}
    </label>
  );
}
