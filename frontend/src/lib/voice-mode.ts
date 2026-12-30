import { create } from 'zustand';

/**
 * Shared hands-free voice mode flag. Kept outside the main app store so
 * ChatArea (autoplay), InputArea (controls) and the speech hook can coordinate
 * without every voice event touching persisted app settings.
 */
interface VoiceModeStore {
  active: boolean;
  setActive: (active: boolean) => void;
  reset: () => void;
}

export const useVoiceModeStore = create<VoiceModeStore>((set) => ({
  active: false,
  setActive: (active) => set({ active }),
  reset: () => set({ active: false }),
}));
