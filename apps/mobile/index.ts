// Runtime checks and the secure random source come first, before any wallet code loads.
import './src/polyfills';
import { registerRootComponent } from 'expo';
import { App } from './src/App';

registerRootComponent(App);
