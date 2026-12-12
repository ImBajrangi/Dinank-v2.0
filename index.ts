import { registerRootComponent } from 'expo';

// Register background OTA update check task in global module scope for Android WorkManager
import './src/services/backgroundUpdater';
import App from './App';

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
