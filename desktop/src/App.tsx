import './styles/workbench.css';
import { AppShell } from './components/layout/AppShell';
import { AccountUndoProvider } from './state/accountUndo';
import { NavigationProvider } from './state/navigation';
import { ToastProvider } from './state/toast';
import { SchedulePrefillProvider } from './state/workbenchDraft';
import { WorkspaceProvider } from './state/workspace';

export default function App() {
  return (
    <ToastProvider>
      <WorkspaceProvider>
        <NavigationProvider>
          <SchedulePrefillProvider>
            <AccountUndoProvider>
              <AppShell />
            </AccountUndoProvider>
          </SchedulePrefillProvider>
        </NavigationProvider>
      </WorkspaceProvider>
    </ToastProvider>
  );
}
