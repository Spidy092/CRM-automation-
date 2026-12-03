import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface Props {
  name: string;
  page: number;
  count: number;
  busy: boolean;
  hasNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
}

export function CampaignPager({ name, page, count, busy, hasNext, onPrevious, onNext }: Props) {
  return (
    <nav aria-label={`${name} pagination`} className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t pt-3">
      <p className="text-xs text-slate-500" aria-live="polite">
        Page {page}{busy ? ' · Loading…' : ` · ${count} on this page`}
      </p>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" disabled={busy || page <= 1}
          onClick={onPrevious} aria-label={`Previous ${name.toLowerCase()} page`}>
          <ChevronLeft className="mr-1 h-4 w-4" aria-hidden="true" />
          Previous
        </Button>
        <Button size="sm" variant="outline" disabled={busy || !hasNext}
          onClick={onNext} aria-label={`Next ${name.toLowerCase()} page`}>
          Next
          <ChevronRight className="ml-1 h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
    </nav>
  );
}
