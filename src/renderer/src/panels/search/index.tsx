// The Search panel: the archive search field and the sort order in its header, the list (builder, value picker or results) as its body.
import { createSearchController } from '@/frame/searchController';
import { SearchField } from '@/frame/SearchField';
import { SearchBody, SearchSortPicker } from '@/frame/SearchBody';
import { HeaderActions, PanelHeader } from '@/ui/PanelHeader';
import styles from './Search.module.css';

export function SearchPanel() {
  const search = createSearchController('panel');
  return (
    <section class={`cp-panel ${styles.root}`} aria-label="Search">
      <PanelHeader section="search" title="Search">
        {/* Not the tile's grip: presses here select text in the field. */}
        <div class={styles.field} data-twm-no-drag>
          <SearchField search={search} />
        </div>
        <HeaderActions>
          <SearchSortPicker />
        </HeaderActions>
      </PanelHeader>
      <SearchBody search={search} class={styles.body} />
    </section>
  );
}
