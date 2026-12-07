import { useCallback } from 'react';
import toast from 'react-hot-toast';

export default function useGeoLocation() {
  const getLocation = useCallback(() => {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        toast.error('Geolocation is not supported by your browser');
        reject(new Error('Geolocation not supported'));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (position) => {
          resolve({
            user_latitude: position.coords.latitude,
            user_longitude: position.coords.longitude,
          });
        },
        (error) => {
          let msg = 'Could not get your location.';
          if (error.code === 1) msg = 'Location access denied. Please enable GPS and allow location access.';
          else if (error.code === 2) msg = 'Location unavailable. Please check your GPS settings.';
          else if (error.code === 3) msg = 'Location request timed out. Please try again.';
          toast.error(msg);
          reject(error);
        },
        { enableHighAccuracy: false, timeout: 5000, maximumAge: 300000 }
      );
    });
  }, []);

  return { getLocation };
}
