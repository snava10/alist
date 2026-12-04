import { StyleSheet } from 'react-native';

const theme = {
  palette: {
    primary: {
      light: '#42a5f5', // Adjust the color to your preference
      main: '#1976d2',
      dark: '#1565c0',
      white: 'white',
    },
    secondary: {
      main: '#FF5722', // Adjust the color to your preference
    },
    error: {
      light: '#ef5350',
      main: '#d32f2f',
      dark: '#c62828',
    },
  },
};

const buttonBaseStyles = StyleSheet.create({
  button: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 20,
    borderRadius: 4,
    elevation: 3,
    marginRight: 3,
    marginLeft: 3,
  },
});

const buttonVariantStyles = {
  primary: {
    main: {
      backgroundColor: theme.palette.primary.main,
    },
    light: {
      backgroundColor: theme.palette.primary.light,
    },
    dark: {
      backgroundColor: theme.palette.primary.dark,
    },
    outlined: {
      backgroundColor: theme.palette.primary.white,
      borderColor: 'red',
      borderWidth: 1,
    },
  },
  error: {
    main: {
      backgroundColor: theme.palette.error.main,
    },
  },
  text: {
    default: {
      fontSize: 16,
      lineHeight: 21,
      letterSpacing: 0.25,
      color: 'white',
    },
    danger: {
      fontSize: 16,
      lineHeight: 21,
      letterSpacing: 0.25,
      color: 'red',
    },
    dangerSmall: {
      fontSize: 12,
      lineHeight: 15,
      letterSpacing: 0.25,
      color: 'red',
    },
  },
};

const globalStyles = StyleSheet.create({
  button: buttonBaseStyles.button,
  drawerBackdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
  },
  drawerSheet: {
    backgroundColor: 'white',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 32,
    height: '80%',
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: {
      width: 0,
      height: -2,
    },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 5,
  },
  drawerHandle: {
    width: 40,
    height: 5,
    borderRadius: 3,
    backgroundColor: '#d1d1d6',
    alignSelf: 'center',
    marginBottom: 16,
  },
  profileBannerContainer: {
    backgroundColor: '#fff',
    paddingTop: 10,
    flexDirection: 'column',
    alignItems: 'center',
  },
  searchInput: {
    flex: 1,
    height: 40,
    paddingVertical: 0,
    fontSize: 18,
  },
  searchContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    marginVertical: 15,
    borderColor: 'gray',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 8,
  },
  searchIcon: {
    marginRight: 8,
    color: 'gray',
  },
  profileTextBanner: {},
  profileTextLabel: {
    fontSize: 20,
    // marginHorizontal: 5,
    // marginVertical: 5,
  },
});

export default { ...globalStyles, button: { ...globalStyles.button, ...buttonVariantStyles } };
